import { describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import { extractRealPdfPagesFromBinary } from "../WoContentRecognizeAndPdfStream";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  exportWppSlidesToVectorPdfBytes,
  launchSlideShowPresenterOverlay,
  recordRehearsedSlideTimings,
  renderWppPresentationCanvas,
  restoreWppTabUiState,
  setWppSlideMasterConfig,
  type WppTransitionType
} from "../WppPresentationCanvas";
import { WPP_TRANSITION_STYLE_ID } from "../WppVectorPdfAndShowExtras";
import { encodeZipStoreArchive } from "../ZipArchiveCodec";

interface ListenerRecord {
  type: string;
  fn: (ev: Record<string, unknown>) => void;
}

class StageP3ClassList {
  private readonly tokens = new Set<string>();
  sync(raw: string): void {
    this.tokens.clear();
    raw.split(/\s+/).filter(Boolean).forEach((tk) => this.tokens.add(tk));
  }
  toString(): string { return Array.from(this.tokens).join(" "); }
  add(...items: string[]): void { items.forEach((it) => { if (it) this.tokens.add(it); }); }
  remove(...items: string[]): void { items.forEach((it) => this.tokens.delete(it)); }
  contains(tk: string): boolean { return this.tokens.has(tk); }
  toggle(tk: string, force?: boolean): boolean {
    const next = force === undefined ? !this.tokens.has(tk) : force;
    if (next) this.tokens.add(tk);
    else this.tokens.delete(tk);
    return next;
  }
}

function toCamelDatasetKey(kebab: string): string {
  return kebab.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

class StageP3Element {
  readonly tagName: string;
  id = "";
  value = "";
  type = "";
  textContent = "";
  disabled = false;
  draggable = false;
  tabIndex = 0;
  width = 0;
  height = 0;
  contentEditable = "inherit";
  parentElement: StageP3Element | null = null;
  readonly children: StageP3Element[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = { cssText: "" };
  readonly classList = new StageP3ClassList();
  private readonly attrs = new Map<string, string>();
  private readonly listeners: ListenerRecord[] = [];

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get className(): string { return this.classList.toString(); }
  set className(v: string) { this.classList.sync(v); }
  get innerHTML(): string { return ""; }
  set innerHTML(_v: string) {
    this.children.forEach((ch) => { ch.parentElement = null; });
    this.children.length = 0;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
    if (k.startsWith("data-")) this.dataset[toCamelDatasetKey(k.slice(5))] = v;
  }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  getContext(): null { return null; }
  focus(): void {}
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 10, top: 20, right: 970, bottom: 560, width: 960, height: 540 };
  }
  appendChild(ch: StageP3Element): StageP3Element {
    if (ch.parentElement) ch.remove();
    ch.parentElement = this;
    this.children.push(ch);
    return ch;
  }
  append(...nodes: Array<StageP3Element | string>): void {
    for (const nd of nodes) if (typeof nd !== "string") this.appendChild(nd);
  }
  remove(): void {
    if (!this.parentElement) return;
    const pos = this.parentElement.children.indexOf(this);
    if (pos >= 0) this.parentElement.children.splice(pos, 1);
    this.parentElement = null;
  }
  addEventListener(type: string, fn: (ev: Record<string, unknown>) => void): void {
    this.listeners.push({ type, fn });
  }
  dispatchEvent(ev: Record<string, unknown>): boolean {
    const full: Record<string, unknown> = { target: this, preventDefault: () => {}, stopPropagation: () => {}, ...ev };
    const evType = String(full.type ?? "");
    for (const entry of [...this.listeners]) if (entry.type === evType) entry.fn(full);
    return true;
  }
  click(): void { this.dispatchEvent({ type: "click", button: 0 }); }
  querySelector(sel: string): StageP3Element | null { return this.querySelectorAll(sel)[0] ?? null; }
  querySelectorAll(sel: string): StageP3Element[] {
    const hits: StageP3Element[] = [];
    const walk = (node: StageP3Element): void => {
      for (const ch of node.children) {
        if (matchesSimpleSelector(ch, sel)) hits.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return hits;
  }
}

function matchesToken(el: StageP3Element, tok: string): boolean {
  if (tok.startsWith("#")) return el.id === tok.slice(1);
  if (tok.startsWith(".")) return el.classList.contains(tok.slice(1));
  if (tok.startsWith("[") && tok.endsWith("]")) {
    const body = tok.slice(1, -1);
    const eq = body.indexOf("=");
    const attr = eq >= 0 ? body.slice(0, eq).trim() : body.trim();
    const expected = eq >= 0 ? body.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "") : null;
    const actual = attr.startsWith("data-") ? el.dataset[toCamelDatasetKey(attr.slice(5))] : el.getAttribute(attr);
    return expected === null ? actual !== undefined && actual !== null : actual === expected;
  }
  return el.tagName === tok.toUpperCase();
}

function matchesSimpleSelector(el: StageP3Element, selector: string): boolean {
  const parts = selector.trim().match(/(#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[^\]]+\]|[A-Za-z0-9_-]+)/g) ?? [];
  return parts.length > 0 && parts.every((tk) => matchesToken(el, tk));
}

interface ScheduledTimerRecord {
  id: number;
  delayMs: number;
  cb: () => void;
  cleared: boolean;
}

function withStageP3Dom<T>(run: (body: StageP3Element, timers: ScheduledTimerRecord[]) => T): T {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevWin = g.window;
  const body = new StageP3Element("body");
  const timers: ScheduledTimerRecord[] = [];
  let seq = 1;
  g.document = {
    body,
    documentElement: new StageP3Element("html"),
    createElement: (tag: string) => new StageP3Element(tag),
    createTextNode: () => new StageP3Element("#text"),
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
    setTimeout: (cb: () => void, ms?: number) => {
      const id = seq++;
      timers.push({ id, delayMs: ms ?? 0, cb, cleared: false });
      return id;
    },
    clearTimeout: (id: number) => {
      const hit = timers.find((tItem) => tItem.id === id);
      if (hit) hit.cleared = true;
    },
    setInterval: () => seq++,
    clearInterval: () => {}
  };
  try {
    return run(body, timers);
  } finally {
    g.document = prevDoc;
    g.window = prevWin;
  }
}

function buildExternalTransitionPptx(slideXml: string): Uint8Array {
  const enc = new TextEncoder();
  return encodeZipStoreArchive([
    { fileName: "ppt/presentation.xml", content: enc.encode('<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>') },
    { fileName: "ppt/_rels/presentation.xml.rels", content: enc.encode('<Relationships><Relationship Id="rId1" Type="slide" Target="slides/slide1.xml"/></Relationships>') },
    { fileName: "ppt/slides/slide1.xml", content: enc.encode(slideXml) }
  ]);
}

function collectElementVisibleTexts(root: StageP3Element): string {
  const bucket: string[] = [root.textContent];
  for (const ch of root.children) bucket.push(collectElementVisibleTexts(ch));
  return bucket.join(" ");
}

function assertStrictPdf14XrefIntegrity(pdfBytes: Uint8Array): string {
  const pdfText = new TextDecoder("utf-8").decode(pdfBytes);
  expect(pdfText.startsWith("%PDF-1.4\n")).toBe(true);
  const xrefMatch = pdfText.match(/xref\n0 (\d+)\n0000000000 65535 f \n([\s\S]+?)trailer << \/Size \1 \/Root 1 0 R >>\nstartxref\n(\d+)\n%%EOF\n$/);
  expect(xrefMatch).not.toBeNull();
  const xrefByteOffset = Number(xrefMatch?.[3] ?? -1);
  expect(new TextDecoder("utf-8").decode(pdfBytes.slice(xrefByteOffset, xrefByteOffset + 5))).toBe("xref\n");
  const entryLines = (xrefMatch?.[2] ?? "").replace(/\n$/, "").split("\n");
  entryLines.forEach((line, idx) => {
    const m = line.match(/^(\d{10}) 00000 n $/);
    expect(m).not.toBeNull();
    const off = Number(m?.[1] ?? -1);
    const expectedObjPrefix = `${idx + 1} 0 obj`;
    expect(new TextDecoder("utf-8").decode(pdfBytes.slice(off, off + expectedObjPrefix.length))).toBe(expectedObjPrefix);
  });
  return pdfText;
}

async function verifySixTransitionsAndPptxRoundtrip(): Promise<void> {
  restoreWppTabUiState();
  const slides = createInitialWppSlides();
  while (slides.length < 6) applyCommandToWppSlides(slides, slides.length - 1, "NewSlide");
  const cmds: Array<[string, string | undefined, WppTransitionType]> = [
    ["fade", undefined, "fade"],
    ["push", undefined, "push"],
    ["wipe", undefined, "wipe"],
    ["split", undefined, "split"],
    ["zoom", undefined, "zoom"],
    ["prism", undefined, "cube"]
  ];
  cmds.forEach(([cmd, payload, expected], idx) => {
    applyCommandToWppSlides(slides, idx, cmd, payload);
    expect(slides[idx].transitionType).toBe(expected);
  });
  applyCommandToWppSlides(slides, 5, "TransitionDuration", "1.25s");
  slides[5].advanceAfterSec = 3.5;
  withStageP3Dom((body) => {
    const vp = renderWppPresentationCanvas(slides, 5, () => {}) as unknown as StageP3Element;
    body.appendChild(vp);
    const styleNode = body.querySelector(`#${WPP_TRANSITION_STYLE_ID}`);
    expect(styleNode?.textContent).toContain("perspective(1200px)");
    expect(styleNode?.textContent).toContain("clip-path:inset(0 50% 0 50%)");
    applyCommandToWppSlides(slides, 5, "PreviewTransition");
    const stageCanvas = vp.querySelector(".wpp-slide-canvas");
    expect(stageCanvas?.dataset.wppTransType).toBe("cube");
    expect(stageCanvas?.style.animationDuration).toBe("1.25s");
  });
  const roundtripped = await importPptxBytesToWppSlides(exportWppSlidesToPptxBytes(slides));
  expect(roundtripped.slice(0, 6).map((s) => s.transitionType)).toEqual(["fade", "push", "wipe", "split", "zoom", "cube"]);
  expect(roundtripped[5].transitionDurationSec).toBe(1.25);
  expect(roundtripped[5].advanceAfterSec).toBe(3.5);
  applyCommandToWppSlides(slides, 5, "SlideTransApplyToAll");
  expect(slides.every((s) => s.transitionType === "cube" && s.transitionDurationSec === 1.25 && s.advanceAfterSec === 3.5)).toBe(true);
}

async function verifyExternalPrismTransitionImport(): Promise<void> {
  const extSlide = `<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/></p:nvSpPr><p:txBody><a:p><a:r><a:t>3D Cube Deck</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:transition spd="slow" advTm="4200"><p:prism/></p:transition></p:sld>`;
  const imported = await importPptxBytesToWppSlides(buildExternalTransitionPptx(extSlide));
  expect(imported[0].transitionType).toBe("cube");
  expect(imported[0].transitionDurationSec).toBe(1.2);
  expect(imported[0].advanceAfterSec).toBe(4.2);
}

function verifyRehearseTimingsAndAutoAdvance(): void {
  const slides = createInitialWppSlides();
  const sum = recordRehearsedSlideTimings(slides, [2.4, 3.6, 5.0]);
  expect(sum).toBe(11);
  expect(slides.map((s) => s.advanceAfterSec)).toEqual([2.4, 3.6, 5]);

  withStageP3Dom((body, timers) => {
    launchSlideShowPresenterOverlay(slides, 0, false, false);
    const firstAuto = timers.find((tItem) => !tItem.cleared && tItem.delayMs === 2400);
    expect(firstAuto).toBeDefined();
    firstAuto?.cb();
    const overlay = body.querySelector("#wo-wpp-presenter-overlay");
    expect(overlay).not.toBeNull();
    const secondAuto = timers.find((tItem) => !tItem.cleared && tItem.delayMs === 3600);
    expect(secondAuto).toBeDefined();
    overlay?.querySelector('[data-presenter-action="exit"]')?.click();
    expect(secondAuto?.cleared).toBe(true);

    slides.forEach((s) => { s.advanceAfterSec = undefined; });
    applyCommandToWppSlides(slides, 0, "RehearseTimings");
    const rehearseHud = body.querySelector('[data-wpp-rehearse-hud="1"]');
    expect(rehearseHud).not.toBeNull();
    rehearseHud?.querySelector('[data-rehearse-action="pause"]')?.click();
    rehearseHud?.querySelector('[data-rehearse-action="pause"]')?.click();
    rehearseHud?.querySelector('[data-rehearse-action="repeat"]')?.click();
    rehearseHud?.querySelector('[data-rehearse-action="next"]')?.click();
    rehearseHud?.querySelector('[data-rehearse-action="save-exit"]')?.click();
    expect(slides[0].advanceAfterSec).toBeGreaterThan(0);
    expect(slides[1].advanceAfterSec).toBeGreaterThan(0);
  });
}

function verifyLaserHighlighterAndEnglishHud(): void {
  const slides = createInitialWppSlides();
  setLocale("en-US");
  try {
    withStageP3Dom((body) => {
      applyCommandToWppSlides(slides, 0, "RehearseTimings");
      const rehearseOverlay = body.querySelector("#wo-wpp-presenter-overlay");
      expect(rehearseOverlay).not.toBeNull();
      expect(/[\u4e00-\u9fff]/.test(collectElementVisibleTexts(rehearseOverlay!))).toBe(false);
      rehearseOverlay?.querySelector('[data-rehearse-action="save-exit"]')?.click();

      launchSlideShowPresenterOverlay(slides, 0);
      const showOverlay = body.querySelector("#wo-wpp-presenter-overlay")!;
      const bottomHud = showOverlay.querySelector(".wpp-presenter-hud")!;
      expect(/[\u4e00-\u9fff]/.test(collectElementVisibleTexts(bottomHud))).toBe(false);

      bottomHud.querySelector('[data-pointer-mode="laser"]')?.click();
      const laserDot = showOverlay.querySelector(".wpp-presenter-laser-dot")!;
      expect(laserDot.style.display).toBe("block");
      const stageWrap = showOverlay.querySelector(".wpp-presenter-stage-wrap")!;
      stageWrap.dispatchEvent({ type: "mousemove", clientX: 210, clientY: 170 });
      expect(laserDot.dataset.laserX).toBe("200");
      expect(laserDot.dataset.laserY).toBe("150");

      bottomHud.querySelector('[data-pointer-mode="highlighter"]')?.click();
      expect(laserDot.style.display).toBe("none");
      stageWrap.dispatchEvent({ type: "mousedown", clientX: 120, clientY: 140 });
      stageWrap.dispatchEvent({ type: "mousemove", clientX: 260, clientY: 220 });
      stageWrap.dispatchEvent({ type: "mouseup", clientX: 260, clientY: 220 });
      expect(slides[0].inkDataUrl).toContain("data:image/png;base64,");

      bottomHud.querySelector('[data-presenter-action="clear-ink"]')?.click();
      expect(slides[0].inkDataUrl).toBeUndefined();
      bottomHud.querySelector('[data-presenter-action="exit"]')?.click();
    });
  } finally {
    setLocale("zh-CN");
  }
}

async function verifyVectorPdf14LandscapeExport(): Promise<void> {
  restoreWppTabUiState();
  const slides = createInitialWppSlides();
  slides[0].headline = "年度战略汇报 Alpha";
  slides[0].subtitle = "Q4 Core Metrics";
  slides[0].bullets = ["营收增长 42%", "向量 PDF 原生导出"];
  slides[0].themeBgColor = "#f0f4ff";
  slides[0].stageLayers = [
    { layerId: "tb-1", layerKind: "table", leftPx: 60, topPx: 280, widthPx: 320, heightPx: 80, tableMatrix: [["指标", "数值"], ["达成率", "99%"]] },
    { layerId: "sh-1", layerKind: "shape", leftPx: 420, topPx: 280, widthPx: 220, heightPx: 64, textContent: "自由矢量形状层", fillHex: "#eff6ff", borderHex: "#2563eb" }
  ];
  slides[1].isHidden = true;
  slides[2].headline = "第三页可见总结 Omega";

  const pdf169 = exportWppSlidesToVectorPdfBytes(slides, "16:9");
  const txt169 = assertStrictPdf14XrefIntegrity(pdf169);
  expect(txt169).toContain("/MediaBox [0 0 842 474]");
  expect(txt169).toContain("/Count 2");
  expect(txt169).toContain("/ToUnicode 5 0 R");
  expect(txt169).toContain("beginbfchar");

  const extracted = await extractRealPdfPagesFromBinary(pdf169, "deck.pdf");
  expect(extracted.length).toBe(2);
  const joinedPage1 = extracted[0].paragraphs.join(" ");
  expect(joinedPage1).toContain("年度战略汇报 Alpha");
  expect(joinedPage1).toContain("营收增长 42%");
  expect(joinedPage1).toContain("自由矢量形状层");
  expect(extracted[1].paragraphs.join(" ")).toContain("第三页可见总结 Omega");

  setWppSlideMasterConfig({ aspectRatio: "4:3" });
  const pdf43 = exportWppSlidesToVectorPdfBytes(slides);
  const txt43 = assertStrictPdf14XrefIntegrity(pdf43);
  expect(txt43).toContain("/MediaBox [0 0 720 540]");
  setWppSlideMasterConfig({ aspectRatio: "16:9" });
}

describe("Stage P3 WPP: 6 Real Transitions + PPTX Roundtrip, Rehearse Timings, Laser/Highlighter HUD & Vector PDF 1.4", () => {
  it("supports all 6 hardware-accelerated transitions, duration/speed, preview, ApplyToAll, and PPTX <p:transition> roundtrip", verifySixTransitionsAndPptxRoundtrip);
  it("imports external OOXML <p:transition spd='slow' advTm='4200'><p:prism/></p:transition> cleanly", verifyExternalPrismTransitionImport);
  it("records rehearse timings in headless & HUD modes and auto-advances slides with clean timer disposal", verifyRehearseTimingsAndAutoAdvance);
  it("drives presenter laser dot & highlighter ink writeback and guarantees zero Chinese in en-US HUDs", verifyLaserHighlighterAndEnglishHud);
  it("exports landscape 16:9 and 4:3 native vector %PDF-1.4 skipping hidden slides with valid ToUnicode CMap and byte-exact xref", verifyVectorPdf14LandscapeExport);
});
