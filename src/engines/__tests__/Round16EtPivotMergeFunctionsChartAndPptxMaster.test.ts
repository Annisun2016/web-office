import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EtCanvasEngineBridge } from "../EtCanvasEngineBridge";
import { buildDynamicEtChartCard } from "../EtCombineFormulaAndFilter";
import { materializePivotTableIntoSheet, renderPivotFieldListTaskPane } from "../EtCoreDialogsAndTaskPanes";
import { EtPivotCache } from "../EtPivotCache";
import { EtPivotTableEngine } from "../EtPivotTableEngine";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  isAllowedEtExternalHyperlink,
  renderEtSpreadsheetCanvas,
  resolveInternalEtHyperlinkTarget,
  type EtSpreadsheetState
} from "../EtSpreadsheetCanvas";
import { executeEtGranularMergeCommand, findIntersectingMergeAnchors } from "../EtMergeAndFillExtras";
import { evaluateDateTextArrayAndDbFunctions } from "../et-functions/EtDateTextAndArrayFunctions";
import { evaluateFinancialFunctions } from "../et-functions/EtFinancialFunctions";
import { coerceEtScalarToBoolean, evaluateStatisticalFunctions } from "../et-functions/EtStatisticalFunctions";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import {
  disposeActiveWppPresenterOverlay,
  exportWppSlidesToVectorPdfBytes,
  launchSlideShowPresenterOverlay,
  renderWppPresentationCanvas,
  type WppSlideData
} from "../WppPresentationCanvas";
import { decodeZipArchive } from "../ZipArchiveCodec";

type DomListener = (ev: FakeEvent) => void;

class FakeEvent {
  public readonly type: string;
  public readonly bubbles: boolean;
  public button = 0;
  public detail = 1;
  public key = "";
  public code = "";
  public keyCode = 0;
  public isComposing = false;
  public ctrlKey = false;
  public metaKey = false;
  public altKey = false;
  public shiftKey = false;
  public clientX = 0;
  public clientY = 0;
  public target: unknown = null;
  public propagationStopped = false;

  constructor(type: string, init?: Record<string, unknown>) {
    this.type = type;
    this.bubbles = Boolean(init?.bubbles);
    if (typeof init?.button === "number") this.button = init.button;
    if (typeof init?.key === "string") this.key = init.key;
    this.ctrlKey = Boolean(init?.ctrlKey);
    this.metaKey = Boolean(init?.metaKey);
    this.altKey = Boolean(init?.altKey);
    this.shiftKey = Boolean(init?.shiftKey);
  }

  public preventDefault(): void {}
  public stopPropagation(): void { this.propagationStopped = true; }
  public stopImmediatePropagation(): void { this.propagationStopped = true; }
}

function camelToKebabCase(prop: string): string {
  return prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

function createStyleProxy(syncAttr: (css: string) => void): Record<string, string> {
  const styleMap = new Map<string, string>();
  const serialize = (): string => Array.from(styleMap.entries()).map(([key, val]) => `${key}:${val};`).join("");
  return new Proxy({} as Record<string, string>, {
    get(_target, prop: string) {
      if (prop === "cssText") return serialize();
      if (prop === "setProperty") {
        return (name: string, val: string): void => {
          styleMap.set(name.toLowerCase(), String(val));
          syncAttr(serialize());
        };
      }
      return styleMap.get(camelToKebabCase(prop)) ?? "";
    },
    set(_target, prop: string, rawVal: string) {
      const strVal = String(rawVal ?? "");
      if (prop === "cssText") {
        styleMap.clear();
        for (const pair of strVal.split(";")) {
          const colon = pair.indexOf(":");
          if (colon > 0) styleMap.set(pair.slice(0, colon).trim().toLowerCase(), pair.slice(colon + 1).trim());
        }
      } else if (strVal === "") {
        styleMap.delete(camelToKebabCase(prop));
      } else {
        styleMap.set(camelToKebabCase(prop), strVal);
      }
      syncAttr(serialize());
      return true;
    }
  });
}

function matchesSimpleToken(node: FakeElement, token: string): boolean {
  let rem = token.trim();
  if (!rem) return false;
  if (rem.endsWith(":first-child")) {
    if (node.parentElement?.children[0] !== node) return false;
    rem = rem.slice(0, -12);
    if (!rem) return true;
  }
  for (const attrM of rem.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
    const actual = node.getAttribute(attrM[1]);
    if (actual === null || (attrM[2] !== undefined && actual !== attrM[2])) return false;
  }
  rem = rem.replace(/\[[^\]]+\]/g, "");
  const idMatch = rem.match(/#([a-zA-Z0-9_-]+)/);
  if (idMatch && node.id !== idMatch[1]) return false;
  rem = rem.replace(/#[a-zA-Z0-9_-]+/g, "");
  for (const clsMatch of rem.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!node.classList.contains(clsMatch[1])) return false;
  }
  const tagPart = rem.replace(/\.[a-zA-Z0-9_-]+/g, "").trim();
  return !tagPart || tagPart === "*" || node.tagName.toLowerCase() === tagPart.toLowerCase();
}

function matchesCompoundChain(node: FakeElement, chainParts: readonly string[]): boolean {
  if (chainParts.length === 0 || !matchesSimpleToken(node, chainParts[chainParts.length - 1])) return false;
  let cursor = node.parentElement;
  for (let i = chainParts.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesSimpleToken(cursor, chainParts[i])) cursor = cursor.parentElement;
    if (!cursor) return false;
    cursor = cursor.parentElement;
  }
  return true;
}

function matchesSelectorList(node: FakeElement, selector: string): boolean {
  return selector.split(",").some((branch) => {
    const parts = branch.trim().split(/\s+/).filter(Boolean);
    return matchesCompoundChain(node, parts);
  });
}

function parseHtmlIntoElement(host: FakeElement, html: string): void {
  host.children = [];
  const stack: FakeElement[] = [host];
  const tagRe = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z0-9:-]+)([^>]*?)(\/?)>|([^<]+)/g;
  const voidTags = new Set(["input", "img", "br", "hr", "col", "circle", "rect", "line", "path", "polyline"]);
  for (let tok = tagRe.exec(html); tok !== null; tok = tagRe.exec(html)) {
    const top = stack[stack.length - 1];
    if (tok[5] !== undefined) {
      top.appendRawText(tok[5].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"));
      continue;
    }
    if (!tok[2]) continue;
    if (tok[1] === "/") {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const child = new FakeElement(tok[2]);
    for (const attrM of (tok[3] ?? "").matchAll(/([a-zA-Z0-9_:-]+)(?:="([^"]*)")?/g)) {
      child.setAttribute(attrM[1], (attrM[2] ?? "").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
    }
    top.appendChild(child);
    if (tok[4] !== "/" && !voidTags.has(tok[2].toLowerCase())) stack.push(child);
  }
}

class FakeElement {
  public readonly tagName: string;
  public parentElement: FakeElement | null = null;
  public children: FakeElement[] = [];
  public value = "";
  public type = "";
  public checked = false;
  public disabled = false;
  public selected = false;
  public contentEditable = "false";
  public tabIndex = -1;
  public rowSpan = 1;
  public colSpan = 1;
  public width = 300;
  public height = 150;
  public src = "";
  public title = "";
  public dir = "";
  public rootConnected = false;
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string | undefined>;
  public readonly classList: { add: (...cls: string[]) => void; remove: (...cls: string[]) => void; toggle: (cls: string, force?: boolean) => boolean; contains: (cls: string) => boolean };
  private ownText = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<DomListener>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.style = createStyleProxy((css) => { if (css) this.attrs.set("style", css); else this.attrs.delete("style"); });
    this.dataset = new Proxy({} as Record<string, string | undefined>, {
      get: (_t, prop: string) => this.attrs.get(`data-${camelToKebabCase(prop)}`),
      set: (_t, prop: string, val: string | undefined) => {
        const attrKey = `data-${camelToKebabCase(prop)}`;
        if (val === undefined) this.attrs.delete(attrKey); else this.attrs.set(attrKey, String(val));
        return true;
      }
    });
    this.classList = this.createClassListHelper();
  }

  private createClassListHelper() {
    const readSet = (): Set<string> => new Set((this.attrs.get("class") ?? "").split(/\s+/).filter(Boolean));
    const writeSet = (setObj: Set<string>): void => { this.attrs.set("class", Array.from(setObj).join(" ")); };
    return {
      add: (...cls: string[]) => { const cur = readSet(); cls.forEach((item) => cur.add(item)); writeSet(cur); },
      remove: (...cls: string[]) => { const cur = readSet(); cls.forEach((item) => cur.delete(item)); writeSet(cur); },
      contains: (cls: string) => readSet().has(cls),
      toggle: (cls: string, force?: boolean) => {
        const cur = readSet();
        const next = force !== undefined ? force : !cur.has(cls);
        if (next) cur.add(cls); else cur.delete(cls);
        writeSet(cur);
        return next;
      }
    };
  }

  public get id(): string { return this.attrs.get("id") ?? ""; }
  public set id(val: string) { this.attrs.set("id", val); }
  public get className(): string { return this.attrs.get("class") ?? ""; }
  public set className(val: string) { this.attrs.set("class", val); }
  public get isConnected(): boolean {
    if (this.rootConnected) return true;
    return this.parentElement ? this.parentElement.isConnected : false;
  }
  public get textContent(): string { return this.ownText + this.children.map((ch) => ch.textContent).join(""); }
  public set textContent(val: string) { this.children = []; this.ownText = String(val ?? ""); }
  public set innerHTML(html: string) { this.ownText = ""; parseHtmlIntoElement(this, html); }
  public get innerHTML(): string { return this.textContent; }
  public appendRawText(txt: string): void { this.ownText += txt; }

  public setAttribute(name: string, val: string): void {
    const lower = name.toLowerCase();
    this.attrs.set(lower, val);
    if (lower === "style") this.style.cssText = val;
    if (lower === "value") this.value = val;
  }
  public getAttribute(name: string): string | null { return this.attrs.get(name.toLowerCase()) ?? null; }
  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  public append(...nodes: Array<FakeElement | string>): void {
    for (const item of nodes) {
      if (typeof item === "string") this.appendRawText(item); else this.appendChild(item);
    }
  }
  public replaceChildren(...nodes: FakeElement[]): void {
    this.children.forEach((ch) => { ch.parentElement = null; });
    this.children = [];
    this.ownText = "";
    nodes.forEach((nd) => this.appendChild(nd));
  }
  public remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((ch) => ch !== this);
    this.parentElement = null;
  }
  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (cur: FakeElement): void => {
      for (const child of cur.children) {
        if (matchesSelectorList(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  public querySelector(selector: string): FakeElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (matchesSelectorList(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  public addEventListener(type: string, fn: DomListener): void {
    const setObj = this.listeners.get(type) ?? new Set<DomListener>();
    setObj.add(fn);
    this.listeners.set(type, setObj);
  }
  public removeEventListener(type: string, fn: DomListener): void { this.listeners.get(type)?.delete(fn); }
  public dispatchEvent(ev: FakeEvent): boolean {
    if (!ev.target) ev.target = this;
    this.listeners.get(ev.type)?.forEach((fn) => fn(ev));
    if (ev.bubbles && !ev.propagationStopped && this.parentElement) this.parentElement.dispatchEvent(ev);
    return true;
  }
  public click(): void { this.dispatchEvent(new FakeEvent("click", { bubbles: true, button: 0 })); }
  public focus(): void {}
  public blur(): void {}
  public getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 0, top: 0, right: 200, bottom: 40, width: 200, height: 40 };
  }
  public getContext(): { clearRect: () => void; beginPath: () => void; moveTo: () => void; lineTo: () => void; stroke: () => void; drawImage: () => void } {
    return { clearRect: () => undefined, beginPath: () => undefined, moveTo: () => undefined, lineTo: () => undefined, stroke: () => undefined, drawImage: () => undefined };
  }
}

function createFakeWindow(winListeners: Map<string, Set<DomListener>>): Record<string, unknown> {
  return {
    innerWidth: 1280,
    innerHeight: 800,
    open: (_url?: string, _target?: string, _features?: string): null => null,
    setTimeout: (cb: () => void, ms?: number) => globalThis.setTimeout(cb, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    setInterval: (cb: () => void, ms?: number) => globalThis.setInterval(cb, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => globalThis.clearInterval(id),
    requestAnimationFrame: (cb: () => void) => globalThis.setTimeout(cb, 0),
    addEventListener: (tp: string, fn: DomListener) => { const setObj = winListeners.get(tp) ?? new Set(); setObj.add(fn); winListeners.set(tp, setObj); },
    removeEventListener: (tp: string, fn: DomListener) => { winListeners.get(tp)?.delete(fn); },
    dispatchEvent: (ev: FakeEvent) => { winListeners.get(ev.type)?.forEach((fn) => fn(ev)); return true; }
  };
}

function installLightweightDomEnvironment(): void {
  const docEl = new FakeElement("html");
  docEl.rootConnected = true;
  const head = docEl.appendChild(new FakeElement("head"));
  const body = docEl.appendChild(new FakeElement("body"));
  const fakeDoc = {
    documentElement: docEl,
    head,
    body,
    activeElement: body,
    fullscreenElement: null,
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (txt: string) => { const sp = new FakeElement("span"); sp.textContent = txt; return sp; },
    getElementById: (id: string) => docEl.querySelector(`#${id}`),
    querySelector: (sel: string) => docEl.querySelector(sel),
    querySelectorAll: (sel: string) => docEl.querySelectorAll(sel),
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
  Object.assign(globalThis, {
    document: fakeDoc,
    window: createFakeWindow(new Map()),
    MouseEvent: FakeEvent,
    KeyboardEvent: FakeEvent,
    HTMLElement: FakeElement,
    HTMLInputElement: FakeElement,
    fetch: () => Promise.resolve({ ok: false })
  });
}

beforeEach(() => {
  installLightweightDomEnvironment();
});

afterEach(() => {
  disposeActiveWppPresenterOverlay();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("R16-19 ET PivotTable strict blank/text separation and aggregations", () => {
  it("separates blanks and text from numbers in AVERAGE, MIN, MAX, COUNT and totals", () => {
    const cache = new EtPivotCache([
      { Region: "East", Quarter: "Q1", Metric: 100 },
      { Region: "East", Quarter: "Q1", Metric: "" },
      { Region: "East", Quarter: "Q2", Metric: "Pending" },
      { Region: "West", Quarter: "Q1", Metric: 50 },
      { Region: "West", Quarter: "Q2", Metric: 200 }
    ]);
    const engine = new EtPivotTableEngine(cache);
    const avgRes = engine.computePivot({ rowField: "Region", colField: "Quarter", valueField: "Metric", summaryType: "AVERAGE" });
    expect(avgRes.matrix[0]).toEqual([100, null]);
    expect(avgRes.rowTotals).toEqual([100, 125]);
    expect(avgRes.grandTotal).toBeCloseTo(350 / 3, 6);

    const minRes = engine.computePivot({ rowField: "Region", colField: "Quarter", valueField: "Metric", summaryType: "MIN" });
    expect(minRes.rowTotals).toEqual([100, 50]);
    expect(minRes.grandTotal).toBe(50);

    const maxRes = engine.computePivot({ rowField: "Region", colField: "Quarter", valueField: "Metric", summaryType: "MAX" });
    expect(maxRes.rowTotals).toEqual([100, 200]);
    expect(maxRes.grandTotal).toBe(200);

    const cntRes = engine.computePivot({ rowField: "Region", colField: "Quarter", valueField: "Metric", summaryType: "COUNT" });
    expect(cntRes.matrix[0]).toEqual([1, 1]);
    expect(cntRes.rowTotals).toEqual([2, 2]);
    expect(cntRes.grandTotal).toBe(4);
  });
});

describe("R16-19 ET PivotTable cross-sheet formulas and full header extraction", () => {
  it("evaluates cross-sheet formulas, definedNames and extracts all sourceRange columns", () => {
    const state: EtSpreadsheetState = {
      selectedCoord: "A1",
      selectionEndCoord: "A1",
      activeSheetIndex: 0,
      definedNames: { TAX_FACTOR: "2" },
      sheets: [
        {
          sheetName: "RawData",
          cells: {
            A1: "Dept", B1: "Base", C1: "C3", D1: "C4", E1: "C5", F1: "Adjusted",
            A2: "RD", B2: "10", C2: "1", D2: "2", E2: "3", F2: "=Rates!A1*TAX_FACTOR",
            A3: "RD", B3: "20", C3: "", D3: "", E3: "", F3: "N/A"
          },
          styles: {}
        },
        { sheetName: "Rates", cells: { A1: "15" }, styles: {} },
        { sheetName: "PivotOut", cells: {}, styles: {} }
      ]
    };
    const entry = {
      id: "pt_1", name: "PT1", sourceSheetName: "RawData", sourceRange: "A1:F3",
      targetRange: "A1:B3", rowField: "Dept", valueField: "Adjusted", summaryType: "MIN" as const
    };
    materializePivotTableIntoSheet(state, state.sheets[2], entry, "A1");
    expect(state.sheets[2].cells.B2).toBe("30");
    expect(state.sheets[2].cells.B3).toBe("30");
    const pane = renderPivotFieldListTaskPane(state, state.sheets[2], entry, () => undefined, () => undefined);
    const opts = Array.from(pane.querySelectorAll(".et-pt-val-sel option")).map((opt) => opt.textContent);
    expect(opts).toEqual(["Dept", "Base", "C3", "C4", "C5", "Adjusted"]);
  });
});

describe("R16-20 ET overlapping merge cleanup and sub-cell unmerge", () => {
  it("cleans intersecting old merges preserving top-left value and unmerges from sub-cell", () => {
    const state = createInitialEtState();
    const sheet = state.sheets[0];
    sheet.cells = { A1: "KeepTopLeft", B2: "InnerVal", C3: "Tail" };
    sheet.styles = { A1: { isBold: true } };
    sheet.merges = { A1: { rowSpan: 2, colSpan: 2 } };
    expect(findIntersectingMergeAnchors(sheet.merges, { minRow: 2, maxRow: 3, minCol: 1, maxCol: 2 })).toHaveLength(1);

    state.selectedCoord = "B2";
    state.selectionAnchorCoord = "B2";
    state.selectionEndCoord = "C3";
    executeEtGranularMergeCommand(state, sheet, "mergecenter");
    expect(sheet.merges.A1).toBeUndefined();
    expect(sheet.cells.A1).toBe("KeepTopLeft");
    expect(sheet.merges.B2).toEqual({ rowSpan: 2, colSpan: 2 });

    state.selectedCoord = "C3";
    state.selectionAnchorCoord = undefined;
    state.selectionEndCoord = "C3";
    executeEtGranularMergeCommand(state, sheet, "unmergefill");
    expect(sheet.merges.B2).toBeUndefined();
    expect(sheet.cells.C3).toBe("InnerVal");
  });
});

describe("R16-20 ET freeze panes hidden row/col skipping and opaque background", () => {
  it("skips hidden rows/cols in freeze offsets, calibrates headings and sets opaque sticky background", () => {
    const state = createInitialEtState();
    const sheet = state.sheets[0];
    sheet.styles = {};
    sheet.rowHeights = { 1: 30, 2: 40 };
    sheet.colWidths = { 0: 100, 1: 120 };
    sheet.hiddenRows = { 1: true };
    sheet.hiddenCols = { 0: true };
    const bridge = new EtCanvasEngineBridge();
    bridge.freezeEngine.setFreeze(2, 2);
    const withHeadings = bridge.computeFreezeCellLayout(3, 2, sheet, 96, 24, true);
    expect(withHeadings.stickyTopPx).toBe(28 + 40);
    expect(withHeadings.stickyLeftPx).toBe(44 + 120);
    const noHeadings = bridge.computeFreezeCellLayout(3, 2, sheet, 96, 24, false);
    expect(noHeadings.stickyTopPx).toBe(40);
    expect(noHeadings.stickyLeftPx).toBe(120);

    sheet.hiddenRows = {};
    sheet.hiddenCols = {};
    applyCommandToEtSpreadsheet(state, "FreezeTopRow");
    const dom = renderEtSpreadsheetCanvas(state, () => undefined, () => undefined);
    const frozenA1 = dom.querySelector<HTMLTableCellElement>('td[data-coord="A1"]')!;
    expect(frozenA1.getAttribute("style") ?? "").toContain("var(--surface-bg, #ffffff)");
  });
});

describe("R16-21 ET dynamic array and Unicode boundary calibration", () => {
  it("validates SEQUENCE, RANDARRAY, UNICHAR, WRAPCOLS, EXPAND, TAKE and DROP", () => {
    expect(evaluateDateTextArrayAndDbFunctions("SEQUENCE", [0, 2])).toBe("#VALUE!");
    expect(evaluateDateTextArrayAndDbFunctions("SEQUENCE", [500, 300])).toBe("#CALC!");
    expect(evaluateDateTextArrayAndDbFunctions("RANDARRAY", [-1, 2])).toBe("#VALUE!");
    expect(evaluateDateTextArrayAndDbFunctions("RANDARRAY", [400, 300])).toBe("#CALC!");
    expect(evaluateDateTextArrayAndDbFunctions("UNICHAR", [0])).toBe("#VALUE!");
    expect(evaluateDateTextArrayAndDbFunctions("UNICHAR", [0xd800])).toBe("#VALUE!");
    expect(evaluateDateTextArrayAndDbFunctions("UNICHAR", [0x110000])).toBe("#VALUE!");
    expect(evaluateDateTextArrayAndDbFunctions("UNICHAR", [65])).toBe("A");

    expect(evaluateDateTextArrayAndDbFunctions("WRAPCOLS", [[[1, 2, 3, 4, 5]], 2, 0])).toEqual([[1, 3, 5], [2, 4, 0]]);
    expect(evaluateDateTextArrayAndDbFunctions("EXPAND", [[[1, 2], [3, 4]], 3, 3, "-"])).toEqual([
      [1, 2, "-"], [3, 4, "-"], ["-", "-", "-"]
    ]);
    expect(evaluateDateTextArrayAndDbFunctions("EXPAND", [[[1, 2], [3, 4]], 1, 3])).toBe("#VALUE!");
    expect(evaluateDateTextArrayAndDbFunctions("TAKE", [[[1, 2, 3], [4, 5, 6], [7, 8, 9]], 2, -2])).toEqual([[2, 3], [5, 6]]);
    expect(evaluateDateTextArrayAndDbFunctions("DROP", [[[1, 2, 3], [4, 5, 6], [7, 8, 9]], 1, 1])).toEqual([[5, 6], [8, 9]]);
  });
});

describe("R16-21 ET calendar, database, financial and statistical functions", () => {
  it("calibrates ISOWEEKNUM, WORKDAY.INTL, NETWORKDAYS.INTL and multi-row OR D* functions", () => {
    expect(evaluateDateTextArrayAndDbFunctions("ISOWEEKNUM", ["2016-01-01"])).toBe(53);
    expect(evaluateDateTextArrayAndDbFunctions("ISOWEEKNUM", ["2019-12-30"])).toBe(1);
    expect(evaluateDateTextArrayAndDbFunctions("WORKDAY.INTL", ["2024-05-03", 1, 7])).toBe(45417);
    expect(evaluateDateTextArrayAndDbFunctions("NETWORKDAYS.INTL", ["2024-05-01", "2024-05-05", "0000001"])).toBe(4);
    expect(evaluateDateTextArrayAndDbFunctions("WORKDAY.INTL", ["2024-05-01", 2, "1111111"])).toBe("#VALUE!");

    const db = [["Dept", "Score"], ["RD", 80], ["QA", 90], ["OPS", 70]];
    const orCrit = [["Dept"], ["RD"], ["QA"]];
    expect(evaluateDateTextArrayAndDbFunctions("DSUM", [db, "Score", orCrit])).toBe(170);
    expect(evaluateDateTextArrayAndDbFunctions("DGET", [db, "Score", [["Dept"], ["NONE"]]])).toBe("#VALUE!");
    expect(evaluateDateTextArrayAndDbFunctions("DGET", [db, "Score", orCrit])).toBe("#NUM!");
  });

  it("calibrates financial serial/ISO dates, CUMIPMT/CUMPRINC payType=1 and SKEW.P/booleans", () => {
    const xnpvIso = evaluateFinancialFunctions("XNPV", [0.1, [[-1000, 1100]], [["2024-01-01", "2025-01-01"]]]);
    const xnpvSerial = evaluateFinancialFunctions("XNPV", [0.1, [[-1000, 1100]], [[45292, 45658]]]);
    expect(xnpvSerial as number).toBeCloseTo(xnpvIso as number, 6);
    expect(evaluateFinancialFunctions("XNPV", [0.1, [[-100, 120]], [["bad-date", "2025-01-01"]]])).toBe("#VALUE!");
    expect(evaluateFinancialFunctions("DISC", ["invalid", "2025-01-01", 97, 100])).toBe("#VALUE!");

    expect(evaluateFinancialFunctions("CUMIPMT", [0.1, 12, 1000, 1, 13, 0])).toBe("#NUM!");
    expect(evaluateFinancialFunctions("CUMIPMT", [0.1, 2, 1000, 1, 1, 1])).toBeCloseTo(0, 8);
    expect(evaluateFinancialFunctions("CUMPRINC", [0.1, 2, 1000, 1, 2, 1])).toBeCloseTo(-1000, 6);

    expect(coerceEtScalarToBoolean("FALSE", true)).toBe(false);
    expect(coerceEtScalarToBoolean("0", true)).toBe(false);
    expect(coerceEtScalarToBoolean(0, true)).toBe(false);
    const pdfAtZero = evaluateStatisticalFunctions("NORM.DIST", [0, 0, 1, "FALSE"]) as number;
    expect(pdfAtZero).toBeCloseTo(1 / Math.sqrt(2 * Math.PI), 5);
    const skewPop = evaluateStatisticalFunctions("SKEW.P", [[2, 3, 4, 5, 11]]) as number;
    expect(skewPop).toBeCloseTo(1.13842, 4);
  });
});

describe("R16-22 ET chart XSS escaping, negative baselines and full circle pie", () => {
  it("escapes chart SVG/legend labels, renders negative bars with zero axis and single-slice circle pie", () => {
    const state = createInitialEtState();
    const sheet = state.sheets[0];
    sheet.cells = {
      A1: "Item", B1: "Profit",
      A2: '<img src=x onerror="1">', B2: "-40",
      A3: "Normal", B3: "80"
    };
    sheet.chartConfig = { kind: "column", dataRange: "A1:B3", showLegend: true, showDataLabels: true, styleTheme: 'Default"><script>' };
    const colCard = buildDynamicEtChartCard(sheet, "column", () => undefined, () => undefined);
    expect(colCard.querySelectorAll("img, script")).toHaveLength(0);
    expect(colCard.querySelector(".et-chart-zero-axis")).not.toBeNull();
    expect(colCard.querySelectorAll("rect")).toHaveLength(2);

    sheet.cells = { A1: "Only", B1: "Val", A2: "Solo", B2: "100" };
    sheet.chartConfig = { kind: "pie", dataRange: "A1:B2", showLegend: false };
    const pieCard = buildDynamicEtChartCard(sheet, "pie", () => undefined, () => undefined);
    expect(pieCard.querySelector("svg circle")).not.toBeNull();
  });
});

describe("R16-22 ET hyperlink protocol allowlist, Ctrl+Click and internal refs", () => {
  it("enforces hyperlink protocol allowlist, supports Ctrl+Click and resolves #C10 and #'Sheet 1'!B6", () => {
    expect(isAllowedEtExternalHyperlink("https://example.com")).toBe(true);
    expect(isAllowedEtExternalHyperlink("mailto:dev@office.cn")).toBe(true);
    expect(isAllowedEtExternalHyperlink("javascript:alert(1)")).toBe(false);
    expect(isAllowedEtExternalHyperlink("data:text/html,<h1>x</h1>")).toBe(false);

    const state: EtSpreadsheetState = {
      selectedCoord: "A1",
      selectionEndCoord: "A1",
      activeSheetIndex: 0,
      sheets: [
        {
          sheetName: "Main",
          cells: { A1: "JumpLocal", A2: "JumpQuoted", A3: "BadLink", A4: "GoodLink" },
          styles: {},
          hyperlinks: { A1: "#C10", A2: "#'Sheet 1'!B6", A3: "javascript:void(0)", A4: "https://example.com" }
        },
        { sheetName: "Sheet 1", cells: { B6: "Target" }, styles: {} }
      ]
    };
    expect(resolveInternalEtHyperlinkTarget(state, "#C10")).toEqual({ sheetIndex: 0, startCoord: "C10", endCoord: "C10" });
    expect(resolveInternalEtHyperlinkTarget(state, "#'Sheet 1'!B6")).toEqual({ sheetIndex: 1, startCoord: "B6", endCoord: "B6" });

    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const dom = renderEtSpreadsheetCanvas(state, () => undefined, () => undefined);
    dom.querySelector<HTMLElement>('td[data-coord="A3"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ctrlKey: true }));
    expect(openSpy).not.toHaveBeenCalled();
    dom.querySelector<HTMLElement>('td[data-coord="A4"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ctrlKey: true }));
    expect(openSpy).toHaveBeenCalledTimes(1);
    dom.querySelector<HTMLElement>('td[data-coord="A2"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ctrlKey: true }));
    expect(state.activeSheetIndex).toBe(1);
    expect(state.selectedCoord).toBe("B6");
  });
});

function buildSamplePptxTableAndWebpSlides(): WppSlideData[] {
  const webpUrl = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
  return [
    {
      slideId: "s1", headline: "", subtitle: "", bullets: [], speakerNotes: "", layoutType: "blank",
      stageLayers: [
        {
          layerId: "tbl-1", layerKind: "table", leftPx: 60, topPx: 80, widthPx: 340, heightPx: 120,
          tableMatrix: [["MergedHeader", "", "Side"], ["R2C1", "R2C2", "R2C3"]],
          mergedCells: ["0,0:0,1"], rowHeightsPx: [48, 72], colWidthsPx: [110, 110, 120]
        },
        { layerId: "pic-webp", layerKind: "picture", leftPx: 420, topPx: 80, widthPx: 120, heightPx: 90, imageUrl: webpUrl }
      ]
    }
  ];
}

describe("R16-23 PPTX slideMaster/slideLayout compliance and full-chain table merges/sizes", () => {
  it("emits slideMaster1/slideLayout1 parts, prunes blank placeholders, preserves webp and table merges", async () => {
    const slides = buildSamplePptxTableAndWebpSlides();
    const dom = renderWppPresentationCanvas(slides, 0, () => undefined);
    const firstRow = dom.querySelector("table tr")!;
    expect(dom.querySelectorAll("table colgroup col")).toHaveLength(3);
    expect(firstRow.children).toHaveLength(2);
    expect((firstRow.children[0] as unknown as HTMLTableCellElement).colSpan).toBe(2);
    expect(firstRow.getAttribute("style") ?? "").toContain("48px");
    expect(new TextDecoder().decode(exportWppSlidesToVectorPdfBytes(slides))).toContain("%PDF-1.4");

    const pptxBytes = exportWppSlidesToPptxBytes(slides);
    const zipMap = await decodeZipArchive(pptxBytes);
    expect(zipMap.has("ppt/slideMasters/slideMaster1.xml")).toBe(true);
    expect(zipMap.has("ppt/slideLayouts/slideLayout1.xml")).toBe(true);
    expect(new TextDecoder().decode(zipMap.get("ppt/presentation.xml")!)).toContain("<p:sldMasterIdLst>");
    const slide1Xml = new TextDecoder().decode(zipMap.get("ppt/slides/slide1.xml")!);
    expect(slide1Xml).not.toContain('name="Title 1"');
    expect(slide1Xml).toContain('gridSpan="2"');
    expect(slide1Xml).toContain('hMerge="1"');

    const roundtripped = await importPptxBytesToWppSlides(pptxBytes);
    const tblLayer = roundtripped[0].stageLayers?.find((ly) => ly.layerKind === "table");
    const picLayer = roundtripped[0].stageLayers?.find((ly) => ly.layerKind === "picture");
    expect(tblLayer?.mergedCells).toEqual(["0,0:0,1"]);
    expect(tblLayer?.rowHeightsPx).toEqual([48, 72]);
    expect(tblLayer?.colWidthsPx).toEqual([110, 110, 120]);
    expect(picLayer?.imageUrl?.startsWith("data:image/webp;base64,")).toBe(true);
  });
});

describe("R16-24 WPP slideshow delay, rewind reset and auto-advance queue", () => {
  it("applies animationDelaySec, resets transform on rewind and finishes animations before auto-advance", () => {
    vi.useFakeTimers();
    const slides: WppSlideData[] = [
      {
        slideId: "s-anim", headline: "Slide 1", subtitle: "", bullets: [], speakerNotes: "", advanceAfterSec: 1,
        stageLayers: [
          { layerId: "a1", layerKind: "shape", leftPx: 40, topPx: 120, widthPx: 160, heightPx: 50, textContent: "Fly", animationType: "flyIn", animationDurationSec: 0.6, animationDelaySec: 0.4 }
        ]
      },
      { slideId: "s-hidden", headline: "Hidden 2", subtitle: "", bullets: [], speakerNotes: "", isHidden: true },
      { slideId: "s-vis3", headline: "Visible 3", subtitle: "", bullets: [], speakerNotes: "" }
    ];
    launchSlideShowPresenterOverlay(slides, 0);
    const getAnimLayer = (): HTMLElement => document.querySelector<HTMLElement>('#wo-wpp-presenter-overlay [data-layer-id="a1"]')!;
    expect(getAnimLayer().style.transform).toContain("translateY(36px)");

    vi.advanceTimersByTime(1000);
    expect(getAnimLayer().style.opacity).toBe("1");
    expect(getAnimLayer().style.transitionDelay).toBe("0.4s");
    expect(document.querySelector("#wo-wpp-presenter-overlay h1")?.textContent).toBe("Slide 1");

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(getAnimLayer().style.opacity).toBe("0");
    expect(getAnimLayer().style.transform).toContain("translateY(36px)");

    vi.advanceTimersByTime(1000);
    vi.advanceTimersByTime(1000);
    expect(document.querySelector("#wo-wpp-presenter-overlay h1")?.textContent).toBe("Visible 3");
  });
});

describe("R16-24 WPP slideshow action targets and hidden slide filtering", () => {
  it("handles [data-wpp-action] with https allowlist and skips hidden slides on Home/End/number jump", () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const slides: WppSlideData[] = [
      { slideId: "h0", headline: "Hidden First", subtitle: "", bullets: [], speakerNotes: "", isHidden: true },
      {
        slideId: "v1", headline: "Visible Second", subtitle: "", bullets: [], speakerNotes: "",
        stageLayers: [
          { layerId: "act-bad", layerKind: "shape", leftPx: 20, topPx: 200, widthPx: 120, heightPx: 40, actionTarget: "javascript:alert(1)" },
          { layerId: "act-ok", layerKind: "shape", leftPx: 160, topPx: 200, widthPx: 120, heightPx: 40, actionTarget: "https://example.com" },
          { layerId: "act-jmp", layerKind: "shape", leftPx: 300, topPx: 200, widthPx: 120, heightPx: 40, actionTarget: "slide:4" }
        ]
      },
      { slideId: "h2", headline: "Hidden Third", subtitle: "", bullets: [], speakerNotes: "", isHidden: true },
      { slideId: "v3", headline: "Visible Fourth", subtitle: "", bullets: [], speakerNotes: "" },
      { slideId: "h4", headline: "Hidden Last", subtitle: "", bullets: [], speakerNotes: "", isHidden: true }
    ];
    launchSlideShowPresenterOverlay(slides, 0);
    expect(document.querySelector("#wo-wpp-presenter-overlay h1")?.textContent).toBe("Visible Second");

    document.querySelector<HTMLElement>('[data-layer-id="act-bad"]')!.click();
    expect(openSpy).not.toHaveBeenCalled();
    expect(document.querySelector("#wo-wpp-presenter-overlay h1")?.textContent).toBe("Visible Second");

    document.querySelector<HTMLElement>('[data-layer-id="act-ok"]')!.click();
    expect(openSpy).toHaveBeenCalledWith("https://example.com", "_blank", "noopener,noreferrer");

    document.querySelector<HTMLElement>('[data-layer-id="act-jmp"]')!.click();
    expect(document.querySelector("#wo-wpp-presenter-overlay h1")?.textContent).toBe("Visible Fourth");

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(document.querySelector("#wo-wpp-presenter-overlay h1")?.textContent).toBe("Visible Second");

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    expect(document.querySelector("#wo-wpp-presenter-overlay h1")?.textContent).toBe("Visible Fourth");
  });
});
