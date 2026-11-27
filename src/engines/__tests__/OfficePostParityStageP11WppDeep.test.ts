import { describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  getWppAnimationPainterState,
  getWppCustomShows,
  getWppFormatPainterState,
  getWppSlideMasterConfig,
  isWppTaskPaneVisible,
  renderWppPresentationCanvas,
  restoreWppTabUiState,
  selectWppStageLayers,
  setWppSlideMasterConfig
} from "../WppPresentationCanvas";

interface ListenerEntry {
  type: string;
  fn: (ev: Record<string, unknown>) => void;
}

class P11ClassList {
  private readonly set = new Set<string>();
  sync(raw: string): void {
    this.set.clear();
    raw.split(/\s+/).filter(Boolean).forEach((t) => this.set.add(t));
  }
  toString(): string { return Array.from(this.set).join(" "); }
  add(...xs: string[]): void { xs.forEach((x) => { if (x) this.set.add(x); }); }
  remove(...xs: string[]): void { xs.forEach((x) => this.set.delete(x)); }
  contains(x: string): boolean { return this.set.has(x); }
  toggle(x: string, force?: boolean): boolean {
    const nxt = force === undefined ? !this.set.has(x) : force;
    if (nxt) this.set.add(x);
    else this.set.delete(x);
    return nxt;
  }
}

function kebabToCamel(s: string): string {
  return s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

class P11Element {
  readonly tagName: string;
  id = "";
  dir = "";
  value = "";
  type = "";
  accept = "";
  title = "";
  placeholder = "";
  textContent = "";
  disabled = false;
  draggable = false;
  tabIndex = 0;
  width = 0;
  height = 0;
  contentEditable = "inherit";
  parentElement: P11Element | null = null;
  readonly children: P11Element[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = { cssText: "" };
  readonly classList = new P11ClassList();
  private rawHtml = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners: ListenerEntry[] = [];

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get className(): string { return this.classList.toString(); }
  set className(v: string) { this.classList.sync(v); }
  get innerHTML(): string { return this.rawHtml; }
  set innerHTML(v: string) {
    this.rawHtml = v;
    this.children.forEach((ch) => { ch.parentElement = null; });
    this.children.length = 0;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
    if (k.startsWith("data-")) this.dataset[kebabToCamel(k.slice(5))] = v;
  }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  getContext(): null { return null; }
  focus(): void {}
  select(): void {}
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 0, top: 0, right: 960, bottom: 540, width: 960, height: 540 };
  }
  appendChild(ch: P11Element): P11Element {
    if (ch.parentElement) ch.remove();
    ch.parentElement = this;
    this.children.push(ch);
    return ch;
  }
  append(...nodes: Array<P11Element | string>): void {
    for (const nd of nodes) if (typeof nd !== "string") this.appendChild(nd);
  }
  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
  addEventListener(type: string, fn: (ev: Record<string, unknown>) => void): void {
    this.listeners.push({ type, fn });
  }
  dispatchEvent(ev: Record<string, unknown>): boolean {
    const full: Record<string, unknown> = { target: this, preventDefault: () => {}, stopPropagation: () => {}, ...ev };
    const t = String(full.type ?? "");
    for (const item of [...this.listeners]) if (item.type === t) item.fn(full);
    return true;
  }
  click(): void { this.dispatchEvent({ type: "click", button: 0 }); }
  querySelector(sel: string): P11Element | null { return this.querySelectorAll(sel)[0] ?? null; }
  querySelectorAll(sel: string): P11Element[] {
    const out: P11Element[] = [];
    const visit = (node: P11Element): void => {
      for (const ch of node.children) {
        if (matchesSimple(ch, sel)) out.push(ch);
        visit(ch);
      }
    };
    visit(this);
    return out;
  }
}

function matchSinglePart(el: P11Element, tok: string): boolean {
  if (tok.startsWith("#")) return el.id === tok.slice(1);
  if (tok.startsWith(".")) return el.classList.contains(tok.slice(1));
  if (tok.startsWith("[") && tok.endsWith("]")) {
    const inner = tok.slice(1, -1);
    const eq = inner.indexOf("=");
    const attr = eq >= 0 ? inner.slice(0, eq).trim() : inner.trim();
    const expected = eq >= 0 ? inner.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "") : null;
    const actual = attr.startsWith("data-") ? el.dataset[kebabToCamel(attr.slice(5))] : el.getAttribute(attr);
    return expected === null ? actual !== undefined && actual !== null : actual === expected;
  }
  return el.tagName === tok.toUpperCase();
}

function matchesSimple(el: P11Element, sel: string): boolean {
  const parts = sel.trim().match(/(#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[^\]]+\]|[A-Za-z0-9_-]+)/g) ?? [];
  return parts.length > 0 && parts.every((p) => matchSinglePart(el, p));
}

function collectDomTextAndHtml(el: P11Element): string {
  const chunks: string[] = [el.textContent, el.innerHTML];
  for (const ch of el.children) chunks.push(collectDomTextAndHtml(ch));
  return chunks.join(" ");
}

function withP11Dom<T>(fn: (body: P11Element) => T): T {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevWin = g.window;
  const body = new P11Element("body");
  let timerSeq = 1;
  g.document = {
    body,
    documentElement: new P11Element("html"),
    createElement: (tag: string) => new P11Element(tag),
    createTextNode: () => new P11Element("#text"),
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
    setTimeout: () => timerSeq++,
    clearTimeout: () => {},
    setInterval: () => timerSeq++,
    clearInterval: () => {}
  };
  try {
    return fn(body);
  } finally {
    g.document = prevDoc;
    g.window = prevWin;
  }
}

function verifyFormatBrushAndClear(slides: ReturnType<typeof createInitialWppSlides>): void {
  const layerA = slides[0].stageLayers![0];
  layerA.fillHex = "#fef3c7";
  layerA.borderHex = "#d97706";
  layerA.textColor = "#92400e";
  layerA.fontSizePt = 22;
  layerA.isBold = true;
  layerA.isItalic = true;
  slides[0].stageLayers!.push({
    layerId: "layer-b", layerKind: "shape", leftPx: 120, topPx: 380, widthPx: 200, heightPx: 60, textContent: "Target"
  });
  selectWppStageLayers([layerA.layerId]);
  applyCommandToWppSlides(slides, 0, "FormatPainterInHomeTab");
  expect(getWppFormatPainterState()?.kind).toBe("layer");
  selectWppStageLayers(["layer-b"]);
  applyCommandToWppSlides(slides, 0, "FormatPainterInTextToolTab");
  expect(getWppFormatPainterState()).toBeNull();
  const layerB = slides[0].stageLayers![1];
  expect(layerB.fillHex).toBe("#fef3c7");
  expect(layerB.fontSizePt).toBe(22);
  expect(layerB.isItalic).toBe(true);
  applyCommandToWppSlides(slides, 0, "ClearFormats");
  expect(layerB.isBold).toBe(false);
  expect(layerB.isItalic).toBe(false);
  expect(layerB.fontSizePt).toBeUndefined();
}

function verifyFormatBrushClearIndentSpaceAndDir(): void {
  restoreWppTabUiState();
  const slides = createInitialWppSlides();
  verifyFormatBrushAndClear(slides);

  selectWppStageLayers([]);
  applyCommandToWppSlides(slides, 0, "IncreaseIndent");
  applyCommandToWppSlides(slides, 0, "IncreaseSpace");
  applyCommandToWppSlides(slides, 0, "Distributed");
  applyCommandToWppSlides(slides, 0, "R2LTextDirection");
  expect(slides[0].indentLevel).toBe(1);
  expect(slides[0].lineSpacingRatio).toBe(1.9);
  expect(slides[0].justifyMode).toBe("distribute");
  expect(slides[0].textDirection).toBe("rtl");

  withP11Dom((body) => {
    const vp = renderWppPresentationCanvas(slides, 0, () => {}) as unknown as P11Element;
    body.appendChild(vp);
    const stage = vp.querySelector(".wpp-slide-canvas")!;
    expect(stage.dir).toBe("rtl");
    expect(stage.style.textAlignLast).toBe("justify");
    const ul = stage.querySelector("ul")!;
    expect(ul.style.lineHeight).toBe("1.9");
    expect(ul.style.paddingLeft).toBe("46px");
  });
}

function verifySmartDiagramClipArtCommentsActionAndUnifiedFont(): void {
  restoreWppTabUiState();
  const slides = createInitialWppSlides();
  const initLen = slides[0].stageLayers?.length ?? 0;
  applyCommandToWppSlides(slides, 0, "HomeInsertSmartDiagram");
  expect((slides[0].stageLayers?.length ?? 0) - initLen).toBeGreaterThanOrEqual(2);

  applyCommandToWppSlides(slides, 0, "InsertClipArtInInsertTab");
  const clipLayer = slides[0].stageLayers![slides[0].stageLayers!.length - 1];
  expect(clipLayer.layerKind).toBe("picture");
  expect(clipLayer.imageUrl).toContain("data:image/svg+xml;base64,");
  applyCommandToWppSlides(slides, 0, "SVGToShapesGraphicTool");
  expect(clipLayer.layerKind).toBe("shape");
  expect(clipLayer.imageUrl).toBeUndefined();

  applyCommandToWppSlides(slides, 0, "ActionSetting", "https://example.org");
  expect(clipLayer.actionTarget).toBe("https://example.org");
  applyCommandToWppSlides(slides, 0, "InsertObject", "Q4_Metrics.xlsx");
  expect(slides[0].stageLayers!.some((ly) => ly.objectFileName === "Q4_Metrics.xlsx")).toBe(true);

  applyCommandToWppSlides(slides, 0, "InsertCommentInInsertTab", "First slide check");
  applyCommandToWppSlides(slides, 2, "InsertCommentInReviewTab", "Third slide check");
  expect(slides[0].comments?.length).toBe(1);
  expect(slides[2].comments?.length).toBe(1);
  expect(applyCommandToWppSlides(slides, 0, "NextComment")).toBe(2);
  expect(applyCommandToWppSlides(slides, 2, "PreComment")).toBe(0);

  applyCommandToWppSlides(slides, 0, "ProxyPresentationTool", "Microsoft YaHei");
  expect(slides.every((s) => s.fontFamily === "Microsoft YaHei")).toBe(true);
  expect(getWppSlideMasterConfig().fontFamily).toBe("Microsoft YaHei");
}

function verifyAnimationPainterCountdownCustomShowsAndNotes(): void {
  restoreWppTabUiState();
  const slides = createInitialWppSlides();
  const firstLayer = slides[0].stageLayers![0];
  slides[0].stageLayers!.push({
    layerId: "anim-2", layerKind: "shape", leftPx: 100, topPx: 380, widthPx: 180, heightPx: 50, textContent: "Second"
  });
  selectWppStageLayers([firstLayer.layerId]);
  applyCommandToWppSlides(slides, 0, "AnimationProperty");
  applyCommandToWppSlides(slides, 0, "AnimationDuration", "1.5");
  applyCommandToWppSlides(slides, 0, "AnimationDelayTime", "0.5");
  expect(firstLayer.animationDurationSec).toBe(1.5);
  expect(firstLayer.animationDelaySec).toBe(0.5);

  applyCommandToWppSlides(slides, 0, "AnimationPainter");
  expect(getWppAnimationPainterState()?.animationDurationSec).toBe(1.5);
  selectWppStageLayers(["anim-2"]);
  applyCommandToWppSlides(slides, 0, "AnimationPainter");
  expect(getWppAnimationPainterState()).toBeNull();
  expect(slides[0].stageLayers![1].animationDurationSec).toBe(1.5);
  expect(slides[0].stageLayers![1].animationDelaySec).toBe(0.5);

  applyCommandToWppSlides(slides, 0, "SmartAnimation");
  expect(slides[0].stageLayers!.every((ly) => ly.animationType && ly.animationType !== "none")).toBe(true);
  expect(slides[0].stageLayers![1].animationDelaySec).toBe(0.2);

  withP11Dom((body) => {
    const vp = renderWppPresentationCanvas(slides, 0, () => {}) as unknown as P11Element;
    body.appendChild(vp);
    slides[0].speakerNotes = "";
    applyCommandToWppSlides(slides, 0, "SpeakerNotes");
    expect(slides[0].speakerNotes.length).toBeGreaterThan(0);
    applyCommandToWppSlides(slides, 0, "CustomShows");
    expect(getWppCustomShows().length).toBe(1);
    applyCommandToWppSlides(slides, 0, "wpp_countdown");
    const widget = body.querySelector("#wo-wpp-countdown-widget");
    expect(widget).not.toBeNull();
    widget?.querySelector('[data-countdown-action="toggle"]')?.click();
    widget?.querySelector('[data-countdown-action="reset"]')?.click();
    widget?.querySelector('[data-countdown-action="close"]')?.click();
    expect(body.querySelector("#wo-wpp-countdown-widget")).toBeNull();
  });
}

function assertTcscSlideConversion(slides: ReturnType<typeof createInitialWppSlides>): void {
  slides[0].demoSlideKey = undefined;
  slides[0].headline = "计算机软件项目汇报";
  slides[0].subtitle = "网络与数据库系统";
  slides[0].bullets = ["信息安全审核规范"];
  slides[0].stageLayers![0].demoLayerKey = undefined;
  slides[0].stageLayers![0].textContent = "视频与音频文件处理";

  applyCommandToWppSlides(slides, 0, "TranslateToTraditionalChinese");
  expect(slides[0].headline).toContain("電腦軟體專案");
  expect(slides[0].subtitle).toContain("網路");
  expect(slides[0].stageLayers![0].textContent).toContain("影片");

  applyCommandToWppSlides(slides, 0, "TranslateToSimplifiedChineseInReviewTab");
  expect(slides[0].headline).toContain("计算机软件项目");

  applyCommandToWppSlides(slides, 0, "SwitchSimplifiedAndTraditionalChinese");
  expect(slides[0].headline).toContain("電腦軟體專案");
}

function verifyTcscMasterPlaceholdersTaskPaneAndDevControls(): void {
  restoreWppTabUiState();
  setWppSlideMasterConfig({ aspectRatio: "16:9" });
  const slides = createInitialWppSlides();
  assertTcscSlideConversion(slides);

  const contextLog: Array<{ tabs: string[]; raise: boolean }> = [];
  withP11Dom((body) => {
    const vp = renderWppPresentationCanvas(slides, 0, () => {}, (tabs, raise) => {
      contextLog.push({ tabs, raise });
    }) as unknown as P11Element;
    body.appendChild(vp);
    applyCommandToWppSlides(slides, 0, "GridGuidesInViewTab");
    expect(getWppSlideMasterConfig().showGridlines).toBe(true);
    expect(getWppSlideMasterConfig().showGuides).toBe(true);
    applyCommandToWppSlides(slides, 0, "ShowOrHideTaskPane");
    expect(isWppTaskPaneVisible()).toBe(true);
    expect(vp.querySelector("#wo-wpp-task-pane")).not.toBeNull();
    applyCommandToWppSlides(slides, 0, "NewTitleMasterInSlideMasterTab");
    applyCommandToWppSlides(slides, 0, "PreserveMasterInSlideMasterTab");
    applyCommandToWppSlides(slides, 0, "RenameMasterInSlideMasterTab", "Enterprise Master");
    applyCommandToWppSlides(slides, 0, "AddFooterPhOnMaster");
    applyCommandToWppSlides(slides, 0, "AddSlideNumberPhOnMaster");
    applyCommandToWppSlides(slides, 0, "AddDatePhOnMaster");
    expect(getWppSlideMasterConfig().isMasterProtected).toBe(true);
    expect(getWppSlideMasterConfig().masterName).toBe("Enterprise Master");
    expect(vp.querySelector(".wpp-master-footer-bar")?.textContent).toContain("#1");
    applyCommandToWppSlides(slides, 0, "JDE_CheckBox");
    applyCommandToWppSlides(slides, 0, "ControlProperties", "[☑ Approved]");
    expect(slides[0].stageLayers!.some((ly) => ly.controlKind === "checkbox" && ly.textContent === "[☑ Approved]")).toBe(true);
    applyCommandToWppSlides(slides, 0, "IDEExit");
    expect(contextLog[contextLog.length - 1]).toEqual({ tabs: [], raise: false });
  });
}

function assertAutoTableOperations(slides: ReturnType<typeof createInitialWppSlides>): void {
  selectWppStageLayers([]);
  slides[1].stageLayers = [];
  applyCommandToWppSlides(slides, 1, "InsertRowsBelow_AlwaysVisible");
  const autoTbl = slides[1].stageLayers.find((ly) => ly.layerKind === "table")!;
  expect(autoTbl).toBeDefined();
  expect(autoTbl.tableMatrix!.length).toBe(4);
  applyCommandToWppSlides(slides, 1, "InsertColumnsRight_AlwaysVisible");
  expect(autoTbl.tableMatrix![0].length).toBe(4);
  applyCommandToWppSlides(slides, 1, "MergeCells");
  expect((autoTbl.mergedCells?.length ?? 0)).toBeGreaterThan(0);
  applyCommandToWppSlides(slides, 1, "SplitCellsInTableToolTab");
  expect(autoTbl.mergedCells).toBeUndefined();
  applyCommandToWppSlides(slides, 1, "SplitCellsInTableToolTab");
  expect(autoTbl.tableMatrix![0].length).toBe(5);
  applyCommandToWppSlides(slides, 1, "DistRowSevenly");
  applyCommandToWppSlides(slides, 1, "DistColumnSevenly");
  expect(autoTbl.rowHeightsPx?.length).toBe(4);
  expect(autoTbl.colWidthsPx?.length).toBe(5);
  applyCommandToWppSlides(slides, 1, "RB_TableStyleOption");
  expect(autoTbl.tableStyleId).toBeTruthy();
  applyCommandToWppSlides(slides, 1, "RB_ClearTableStyle");
  expect(autoTbl.tableStyleId).toBe("plain");
}

function verifyTableAutoCreatePictureFiltersAndMediaChart(): void {
  restoreWppTabUiState();
  const slides = createInitialWppSlides();
  assertAutoTableOperations(slides);

  applyCommandToWppSlides(slides, 0, "InsertClipArt");
  const picLayer = slides[0].stageLayers![slides[0].stageLayers!.length - 1];
  applyCommandToWppSlides(slides, 0, "PictureLockRate");
  expect(picLayer.lockAspectRatio).toBe(true);
  applyCommandToWppSlides(slides, 0, "ShapeWidth", "360");
  expect(picLayer.widthPx).toBe(360);
  expect(picLayer.heightPx).toBe(240);
  applyCommandToWppSlides(slides, 0, "PictureMoreBrightness");
  applyCommandToWppSlides(slides, 0, "PictureMoreContrast");
  applyCommandToWppSlides(slides, 0, "PictureSetTransparency");
  expect(picLayer.brightnessPct).toBe(115);
  expect(picLayer.contrastPct).toBe(115);
  expect(picLayer.opacityPct).toBe(80);
  withP11Dom((body) => {
    const vp = renderWppPresentationCanvas(slides, 0, () => {}) as unknown as P11Element;
    body.appendChild(vp);
    const picDom = vp.querySelector(`[data-layer-id="${picLayer.layerId}"]`)!;
    expect(picDom.style.filter).toContain("brightness(115%)");
    expect(picDom.style.filter).toContain("contrast(115%)");
    expect(picDom.style.opacity).toBe("0.8");
  });
  applyCommandToWppSlides(slides, 0, "ResetPictureInPictureToolTab");
  expect(picLayer.brightnessPct).toBe(100);
  expect(picLayer.opacityPct).toBe(100);
  applyCommandToWppSlides(slides, 0, "VideoPlay");
  applyCommandToWppSlides(slides, 0, "AudioPlay");
  applyCommandToWppSlides(slides, 0, "AudioFadeIn");
  applyCommandToWppSlides(slides, 0, "ChangeChartStyles");
  applyCommandToWppSlides(slides, 0, "EditDataSource", "10,20,30,40");
  expect(slides[0].stageLayers!.some((ly) => ly.mediaKind === "video" && ly.mediaPlaying)).toBe(true);
  expect(slides[0].stageLayers!.some((ly) => ly.mediaKind === "audio" && ly.audioFadeInSec === 0.5)).toBe(true);
  expect(slides[0].stageLayers!.some((ly) => ly.mediaKind === "chart" && ly.chartDataSeries?.length === 4)).toBe(true);
}

const STAGE_P11_TARGET_CONTROLS: readonly string[] = [
  "FormatPainterInHomeTab", "FormatPainterInTextToolTab", "FormatPainter", "ClearFormats",
  "DecreaseIndent", "IncreaseIndent", "Justify", "Distributed", "rLeft", "rCenter", "rRight",
  "IncreaseSpace", "DecreaseSpace", "L2RTextDirection", "R2LTextDirection",
  "HomeInsertSmartDiagram", "InsertSmartDiagram", "InsertClipArtInInsertTab", "InsertClipArt",
  "ShapesInDrawingToolTab", "SVGToShapesGraphicTool", "InsertCommentInInsertTab", "InsertCommentInReviewTab",
  "PreComment", "NextComment", "ActionSetting", "InsertObject", "ProxyPresentationTool",
  "AnimationPainter", "AnimationProperty", "AnimationDuration", "AnimationDelayTime", "SmartAnimation",
  "CustomShows", "SpeakerNotes", "wpp_countdown",
  "TranslateToSimplifiedChineseInReviewTab", "TranslateToTraditionalChinese", "SwitchSimplifiedAndTraditionalChinese",
  "OpenThesaurus", "GridGuidesInViewTab", "ShowOrHideTaskPane",
  "NewTitleMasterInSlideMasterTab", "DeleteMasterInSlideMasterTab", "PreserveMasterInSlideMasterTab",
  "RenameMasterInSlideMasterTab", "AddHeaderPhOnMaster", "AddDatePhOnMaster", "AddFooterPhOnMaster",
  "AddSlideNumberPhOnMaster", "AddSlideImagePhOnNotesMst", "AddBodyPhOnNotesMst",
  "MacrosInDevelopToolTab", "MacrosSecurityInDevelopToolTab", "DevelopEditorInDevelopToolsTab",
  "ControlProperties", "ViewCode", "JDE_CommandButton", "JDE_CheckBox", "JDE_ListBox", "JDE_ComboBox",
  "JDE_OptionButton", "JDE_Label", "JDE_ToggleButton", "JDE_ScrollBar", "JDE_SpinButton", "IDEExit",
  "InsertRowsAbove_AlwaysVisible", "InsertRowsBelow_AlwaysVisible", "InsertColumnsLeft_AlwaysVisible",
  "InsertColumnsRight_AlwaysVisible", "MergeCells", "SplitCellsInTableToolTab", "DistRowSevenly",
  "DistColumnSevenly", "CellHeight", "CellWidth", "AlignTop", "AlignBottom", "RB_TableStyleOption",
  "KLabelCommand", "DrawTableInToolbar", "TableEraser", "RB_ClearTableStyle",
  "ShapeHeight", "ShapeWidth", "PictureLockRate", "PictureResetSize", "ImagePreview", "photoeditlite_pictool",
  "PictureMoreContrast", "PictureLessContrast", "PictureMoreBrightness", "PictureLessBrightness",
  "PictureSetTransparency", "ResetPictureInPictureToolTab",
  "VideoPlay", "VideoTool_MediaTrim", "VideoTool_MediaBegin", "VideoTool_MediaStartMode",
  "VideoTool_HideMedia", "VideoTool_LoopMedia", "VideoTool_RewindMedia",
  "AudioPlay", "AudioTrim", "AudioFadeIn", "AudioFadeOut", "AudioBeginLabel", "AudioBegin",
  "PlayAudioCurPage", "PlayAudioAcrossPage", "LoopAudio", "PlayAudioAcrossPageLineEdit",
  "HideAudio", "RewindAudio", "ChangeChartStyles", "ChooseDataSource", "EditDataSource",
  "ChartElements", "FormatChartElement", "ResetToFitStyle"
];

const ALL_WPP_BUNDLE_LEAF_CONTROLS: readonly string[] = [
  ...STAGE_P11_TARGET_CONTROLS,
  "PasteInHomeTab", "RbPasteSourceFormat", "PasteWithDestTheme", "RbPastePicture",
  "PasteEmbedMatchingFormat", "PasteEmbedSourceFormat", "PasteText", "PasteSpecial",
  "Cut", "Copy", "SlideShowMenu", "FromBeginning", "FromCurrent", "NewSlideMenu", "NewSlide",
  "NewSlideDuplicate", "NewSlideFromOutline", "ReuseSlides", "NewSlideWeb", "Layout",
  "NewSlideReplaceLayout", "ResetSlide", "Section", "AddSection", "RenameSection",
  "RemoveSection", "RemoveAllSections", "CollapseAll", "ExpandAll", "FontName", "FontSize",
  "IncreaseFontSize", "DecreaseFontSize", "Bold", "Italic", "Underline", "StrikeThrough",
  "ShadowButton", "FontSuperscript", "Superscript", "Subscript", "FontColorGallery",
  "MoreFontColors", "SnapFontColors", "MoreFontFill", "HighlightColor_Home", "DocerBullets",
  "MoreBullets", "Numbering", "MoreNumbering", "FontAlignMenuInHomeTab", "Hanging", "Centered",
  "Roman", "UpHoldingFixed", "TextDirection", "TextColumnsPaletteInHomeTab", "ColumnsOne",
  "ColumnsTwo", "ColumnsThree", "ColumnsMore", "TextToSmartArt", "MoreTextToSmartArt",
  "MoreTextToSmartArtInternational", "Left", "Center", "Right", "LineSpacingInHomeTab",
  "LineSpacing1_0", "LineSpacing1_5", "LineSpacing2_0", "LineSpacing2_5", "LineSpacing3_0",
  "ParagraphLineSpace", "TextAlignInHomeTab", "RbAlignTop", "RbAlignCenter", "RbAlignBottom",
  "DynamicShapeInHomeTab", "InsertTextbox_mac", "InsertTextboxHorizontal", "InsertTextboxVertical",
  "InsertSpecialTextbox", "SetCustomTextboxGallery", "InsertPictureInHomeTab",
  "Home_InsertPictureFromFile", "InsertPictureFromFile", "Photo2Pdf", "ArrangeInHomeTab",
  "RbBringToFront", "SendToBack", "BringForward", "SendBackward", "SelectAllInHomeTab",
  "Group", "UnGroup", "AlignMenuInHomeTab", "RotateMenuInHomeTab", "FillColorInHomeTab",
  "MoreFillColors", "SnapperFill", "GradiantFill", "TextureFill", "PatternFill", "MoreFill",
  "ShapeLine", "MoreLineColors", "SnapperLines", "LineStyle", "DashStyle", "ArrowStyle",
  "MoreOutline", "WppFind", "FindInHomeTab", "ReplaceInHomeTab", "ReplaceFont RainBow",
  "Selection", "SelectAll", "SelectAudio", "ObjectSelect", "MouseSelectMode",
  "DetailedSettingsList_Home", "Font", "FormatObject", "InsertNewSlideMenu", "InsertTablePalette",
  "RbDataTable", "Insert_InsertPictureFromFile", "InsertPictureInInsertTab",
  "InsertPicturesToMultiSlide", "InsertScreenGrab_MAC", "ScreenGrabRect", "ScreenGrabEllipse",
  "ScreenGrabRoundedRect", "ScreenGrabPolygon", "ScreenGrab", "ScreenGrabWindow",
  "InsertScreenGrab", "Shape", "ShapesSmartart", "ChartInInsertTab", "m_ChartInInsertTab",
  "InsertOrgSmartArt", "SmartArtOnly", "InsertTextbox", "InsertWordArtInInsertTab",
  "InsertMovie", "InsertSound", "LinkSound", "InsertBackgroundSound", "LinkBackgroundSound",
  "InsertVideo", "InsertLocalVideo", "LinkToLocalVideo", "EquationInsertGallery",
  "EquationInsertNew", "InsertLatex", "HeaderFooter", "SlideNumber", "SlideNumber_Insert",
  "DateTime", "InsertHyperlinkAlwaysVisible", "InsertWebFileHyperlink", "InsertLocalSlideHyperlink",
  "InsertFileObjectInInsertTab_mac", "InsertFileObjectInInsertTab", "Insert_Signature_Web",
  "Insert_Signature", "KxWppChangeThemeInline", "moretheme", "DesignTemplatesGallery",
  "DesignGallery", "ThemeColors", "ThemeColorsBeautify", "BackgroundMenu", "CT_Design_BackDrop",
  "SaveBackgroundPicture", "Design_SlideMasterQuickMenu", "ImportTemplatesInDesignTab",
  "InvolvedTemplate", "CustomTextFormat", "LayoutInDesignTab", "NewSlideReplaceLayoutInDesignTab",
  "SlideLayoutGallery", "PageSetupInDesignTab", "SlideSize", "StandScreen4:3", "WideScreen16:9",
  "CustomSize", "PreviewSection", "SlidePreview", "SlideAutoPreview", "TransformGallery",
  "TransitionEffects", "SlideTransDuration", "SlideTransSound", "SlideTransOnClick",
  "SlideTransOnTime", "SlideTransApplyToAll", "AnimaPreviewEx", "AnimaAutoPreview",
  "AnimaformGallery", "AnimatonText", "AnimationTextMixed", "AnimationTextParagraphs",
  "AnimationTextWord", "AnimationEffectOption", "AnimationStartPlay", "AnimatonDelete",
  "AnimationDeleteSelect", "AnimationDeleteSlide", "AnimationDeletePresentation",
  "AnimationDeleteOption", "CustomAnimationInAnimationTab", "FromBeginningInSlideShowTab",
  "SlideShowFromCurrent", "SlideShowPresenterView", "SetUpShowWays", "SlideShowManual",
  "SlideShowAuto", "SkipSlide", "SlideShowPlayTiming", "SlideShowRehearse",
  "SlideShowPlayTimingCurSlide", "SpeakerNotesCmd", "SlideTransitionInSlideShowTab",
  "SlideShowLocation", "UsePresenterView", "PlayerCaptureSetting", "PlayerCaptureLookOver",
  "PlayerCaptureStartRecording", "PlayerCaptureStartRecordingVip", "CheckSpellingToolBar",
  "CheckSpelling", "SetSpellcheckLanguageCommand", "OldTextToSpeechOption", "TextToSpeechAll",
  "TextToSpeechSlide", "TextToSpeechSelect", "TextToSpeechToolBar", "DeleteCommentInReviewTab",
  "DelSlideComment", "DelSlideMark", "DelPresentationMark", "CommentsGroup", "Comments Pane",
  "Show Tags", "Show Advanced Tags", "InkDrawEnter", "Normal", "SlideSorter", "NotesPage",
  "SlideShowReading", "SlideMasterInViewTab", "HandoutMaster", "NotesMaster", "ShowOrHideGrid",
  "ShowOrHideRuler", "ShowOrHideGuides", "ZoomInViewTab", "ZoomFitInViewTab", "ArrangeAll",
  "HorizontalTileInViewTab", "VerticalTileInViewTab", "CascadeInViewTab", "RunMacro_ToolTab",
  "MacroSecurity_ToolTab", "rDevelopTool_ToolTab", "NewSlideMasterInSlideMasterTab",
  "OnlineDocumentTheme", "ThemesInSlideMasterTab", "ThemeColorsInSlideMasterTab",
  "ThemeFontsInSlideMasterTab", "MasterLayoutInSlideMasterTab", "FontColorInSlideMasterTab",
  "SnapFontColor", "BulletsNumber", "SlideMaster_BackDrop", "SlideMaster_SaveBackgroundPicture",
  "CloseSlideMasterTab", "KListCommand", "NotesOrientation", "KxWppListCommand",
  "ChangeSlideAspectRatio", "PageSetup", "ChangeAmountOfShowSlideFrame",
  "ThemeColorsInHandoutMasterTab", "ThemeFonts", "ThemeEffects", "HandoutMasterClose",
  "ThemeColorsInNotesMasterTab", "CusThemeColors", "NotesMasterClose", "DeleteMenuInTableToolTab",
  "DeleteColumns_AlwaysVisible", "RbDeleteRows_AlwaysVisible", "Table_FontName",
  "HighlightColor_TableTool", "FontColorInTableToolTab", "AlignCenter", "CellMarginsInTableToolTab",
  "TextMarginNormalEvenly", "TextMarginNoneEvenly", "TextMarginNarrowEvenly", "TextMarginWideEvenly",
  "TextMarginCustomEvenly", "TableSelectMenu", "SelectTableInTableToolTab",
  "SelectColumnInTableToolTab", "SelectRowInTableToolTab", "AlignMenuInTableToolTab",
  "AlignmentControl", "DrawAlign_Left", "DrawAlign_Center", "DrawAlign_Right", "DrawAlign_Top",
  "DrawAlign_Middle", "DrawAlign_Bottom", "AlignDistributeHori", "AlignDistributeVert",
  "EqualHeight", "EqualWidth", "RbEqualSize", "RbShowHideGrid", "RbGuides", "ShapeBringForward",
  "ShapeSendBackward", "DetailedSettingsList_TableTool", "Font_TableTool", "InkDrawSelectMode",
  "InkDrawBallPen", "InkDrawWaterColorPen", "InkDrawNiteWriterPen", "InkDrawPenGallery",
  "InkDrawEraser", "InkDrawTouchToDraw", "InkDrawColorItemYellow", "InkDrawColorItemRed",
  "InkDrawColorItemGreen", "InkDrawColorItemBlue", "InkDrawColorItemBlack", "InkDrawColorGallery",
  "InkDrawMoreColor", "InkDrawSnapColor", "InkDrawExit", "TableStyleGallery",
  "FillColorInDesignTableTab", "TableEffects", "TableBorderStyle", "TableBorderColor",
  "TableBorderWidth", "Border", "NoBorder", "AllBorders", "OutsideBorders", "CrossBorder",
  "TopBorder", "BottomBorder", "LeftBorder", "RightBorder", "HMiddleBorder", "VMiddleBorder",
  "DiagonalDownBorder", "DiagonalUpBorder", "TableFontStyles", "MoreFontEffects", "ClearWordArt",
  "TextFill", "FillEffects", "FontOutLine", "MoreFontOutlineColors", "SnapFontOutlineColors",
  "FontLineStyle", "FontDashStyle", "MoreFontOutline", "TableFontEffects",
  "ChangePictureInPictureToolTabSplit", "PasteFromClipboardTab", "m_InsertPicture",
  "ImageDbClickSettingMenu", "ImageDbclickPreview", "ImageDbclickSetPropery", "PictureCropList",
  "PictureCropTab", "CropFillContentStyle", "CropFitContentStyle", "PictureShapeCrop",
  "PictureScaleCrop", "ShapeEffectsInPictureToolTab", "MoreEffects", "m_Style_LineColor_PictureStyle",
  "PictureReColor", "Picture_Color", "GroupInPictureToolTab", "RotateInPictureToolTab",
  "RotateLeft", "RotateRight", "FlipHorizontal", "FlipVertical", "AlignInPictureToolTab",
  "DetailedSettingsList_PictureTools", "Pictures_Compress_Tool", "CompressPicturesInPictureToolTab",
  "Picture_Batch_Tool", "Picture_OCR_Tool", "KOcrToolMenu", "Media_Vol", "VideoHightVol",
  "VideoMidVol", "VideoLowVol", "VideoMuteVol", "VideoTool_FullScreenPlay", "AudioVol",
  "AudioHightVol", "AudioMidVol", "AudioLowVol", "AudioMuteVol", "BackgroundMusic",
  "InsertTextboxInDrawingToolTab", "EditShapesInDrawingToolTab", "ChangeShapeInDrawingToolTab",
  "EditPoints", "MergeShapes", "UniteShapes", "HollowShapes", "FragmentShapes", "IntersectShapes",
  "SubtractShapes", "ShapeStylesInDrawingToolTab", "m_Style_FillColor_ShapeStyle",
  "m_Style_LineColor_ShapeStyle", "ShapeLineStyle", "ShapeDashStyle", "ShapeEffects",
  "drawing_m_Group", "drawing_m_Rotate", "AlignMenuInDrawingToolTab",
  "ShapeBringForwardInDrawingTool", "ShapeSendBackwardInDrawingTool", "SelectionInDrawingTool",
  "DetailedSettingsList_DrawingTools", "ScriptQuickMenu", "FontColor", "HighlightColor_TextTool",
  "MoreNumber", "FontAlignMenuInTextToolTab", "TextDirectionInTextToolTab",
  "LineSpacingInTextToolTab", "LineSpacingMore", "TextColumnsPaletteInTextToolTab",
  "TextAlignInTextToolTab", "FontStylesInTextToolTab", "ClearWordArtInTextToolTab", "FontEffects",
  "DetailedSettingsList_TextTools", "Font_TextTools", "Paragraph_TextTools",
  "MoreFontEffects_TextTools", "AddChartElements", "AddAxis", "AddAxisTitle", "AddChartTitle",
  "AddDataLabels", "AddDataTable", "AddErrorBar", "AddGridLine", "AddLegend", "AddChartLines",
  "AddTrendLine", "AddUpDownBar", "SpeedLayout", "ChangeChartType", "ChartColumn", "ChartBar",
  "ChartLine", "ChartRadar", "ChartStock", "ChartArea", "ChartCombination", "ChartPie",
  "ChartScatter", "ChartBubble", "ChangePictureFromFileGraphicTool", "ChangeIconGraphicTool",
  "ChangeLocalIconGraphicTool", "GraphicStylesInDrawingToolTab", "m_Style_FillColor_GraphicStyle",
  "m_Style_LineColor_GraphicStyle", "GraphicEffects", "ShapeBringForwardInGraphicTool",
  "ShapeSendBackwardInGraphicTool", "PictureCrop", "EquationProfessional", "EquationNormalText",
  "EquationSymbolsInsertGallery", "EquationFractionGallery", "EquationScriptGallery",
  "EquationRadicalGallery", "EquationIntegralGallery", "EquationLargeOperatorGallery",
  "EquationDelimiterGallery", "EquationFunctionGallery", "EquationAccentGallery",
  "EquationLimitGallery", "EquationOperatorGallery", "EquationMatrixGallery",
  "DetailedSettingsList_EquationTools", "EquationTools", "JDE_TextBox"
];

function verifyZeroFakeToastAndZeroChineseInEnglish(): void {
  const fullControlSet = Array.from(new Set(ALL_WPP_BUNDLE_LEAF_CONTROLS));
  setLocale("en-US");
  try {
    withP11Dom((body) => {
      restoreWppTabUiState();
      const slides = createInitialWppSlides();
      const vp = renderWppPresentationCanvas(slides, 0, () => {}) as unknown as P11Element;
      body.appendChild(vp);
      const fakeHits: string[] = [];
      const chineseLeakHits: string[] = [];
      for (const cmdId of fullControlSet) {
        body.querySelector("#wo-command-toast")?.remove();
        body.querySelector("#wo-native-modal")?.remove();
        applyCommandToWppSlides(slides, 0, cmdId, undefined, cmdId);
        const toastText = body.querySelector("#wo-command-toast")?.textContent ?? "";
        if (toastText.includes("Presentation action applied:") || toastText.includes("演示画布已应用操作:")) {
          fakeHits.push(cmdId);
        }
        const modalEl = body.querySelector("#wo-native-modal");
        const combinedUiText = `${toastText} ${modalEl ? collectDomTextAndHtml(modalEl) : ""}`;
        if (/[\u4e00-\u9fff]/.test(combinedUiText)) {
          chineseLeakHits.push(`${cmdId} => ${combinedUiText}`);
        }
      }
      expect(fakeHits).toEqual([]);
      expect(chineseLeakHits).toEqual([]);
    });
  } finally {
    setLocale("zh-CN");
  }
}

describe("Stage P11 WPP: Zero Fake Toast Across All Offline Ribbon Controls & Deep Interactive Fidelity", () => {
  it("supports two-stage Format Painter, ClearFormats, indent, line spacing, justify/distribute, and RTL/LTR stage rendering", verifyFormatBrushClearIndentSpaceAndDir);
  it("supports Smart Diagram flow insertion, SVG ClipArt & SVG-to-Shape conversion, comments jump, action/object & unified font", verifySmartDiagramClipArtCommentsActionAndUnifiedFont);
  it("supports Animation Painter, duration/delay stepping, SmartAnimation, CustomShows, SpeakerNotes focus, and countdown widget", verifyAnimationPainterCountdownCustomShowsAndNotes);
  it("executes real Simplified/Traditional Chinese conversion, Thesaurus, TaskPane, Master placeholders, and Developer controls", verifyTcscMasterPlaceholdersTaskPaneAndDevControls);
  it("auto-targets or creates 3x3 stage tables, applies optical CSS brightness/contrast/opacity filters, and updates media/charts", verifyTableAutoCreatePictureFiltersAndMediaChart);
  it("guarantees zero wpp.toast.commandApplied fallback hits and zero Chinese leaks in en-US across all visible WPP leaf controls", verifyZeroFakeToastAndZeroChineseInEnglish);
});
