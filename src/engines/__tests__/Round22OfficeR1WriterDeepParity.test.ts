import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_COLUMN_SPACING_TW, buildPresetColumns } from "../ColumnSettings";
import { computeGridCharPitchTw, createDefaultPageSetupState, toTypoDocGrid } from "../PageSetupSettings";
import { ORIGINAL_OUTLINE_PRESETS } from "../OutlineNumberingModel";
import {
  applyStyleDefinitionToPage,
  findStyleDefinitionById,
  registerCustomStyle,
  toStyleCssMap,
  updateRegisteredStyle
} from "../StyleRegistry";
import { applyDropCapToFirstParagraph, insertMediaIntoWriter } from "../WriterAdvancedCommands";
import {
  isCollapsedRangeAtContainerEnd,
  tryHandleStructuredWriterDelete,
  tryHandleStructuredWriterEnter,
  tryInsertParagraphAboveLeadingTable
} from "../WriterKeyboardStateMachine";
import { applyWoListCommand, refreshWriterListContainerDom } from "../WriterListAndParagraphEngine";
import {
  applyContextualObjectCommand,
  focusWriterObjectFromPageView,
  markTableRectSelectionBetweenCells
} from "../WriterObjectAndTableEngine";
import { setSavedWriterRange } from "../WriterSelectionEngine";
import { handleWriterExtendedShortcut } from "../WriterShortcuts";
import { createWriterTypoPageView } from "../WriterTypoPageView";
import { computeCharGridPitchTw, resolveCharPitchTw } from "../typo/TypoDocGrid";
import { DEFAULT_KINSOKU } from "../typo/TypoKinsokuTables";
import { NORMAL_DOTM_SECTION, NORMAL_DOTM_SETTINGS, NORMAL_PARAGRAPH_PROPS, NORMAL_RUN_PROPS } from "../typo/TypoNormalDotmBaseline";
import { paginateTypoFlow } from "../typo/TypoPaginator";
import { layoutTypoParagraph, type TypoLayoutEnvironment } from "../typo/TypoParagraphLayouter";
import { buildTypoViewIndex, lineCaretX } from "../typo/TypoViewIndex";
import type { TypoParagraph } from "../typo/TypoModel";
import type { TypoTextMeasurer } from "../typo/TypoFontMetrics";

function createUniformSyntheticMeasurer(charWidthTw = 210): TypoTextMeasurer {
  return {
    measureAdvanceTw(text: string, _face, fontSizeTw: number): number {
      let sum = 0;
      const ratio = fontSizeTw / 210;
      for (const ch of Array.from(text)) {
        const isHalf = ch.charCodeAt(0) < 128;
        sum += Math.round((isHalf ? charWidthTw / 2 : charWidthTw) * ratio);
      }
      return sum;
    },
    measureExtentsTw(_face, fontSizeTw: number) {
      return { ascentTw: Math.round(fontSizeTw * 0.8), descentTw: Math.round(fontSizeTw * 0.2) };
    },
    measureLayoutExtentsTw(_face, fontSizeTw: number) {
      return { ascentTw: Math.round(fontSizeTw * 0.8), descentTw: Math.round(fontSizeTw * 0.2), isCjkFont: true };
    }
  };
}

function createBaseEnv(): TypoLayoutEnvironment {
  return {
    section: { ...NORMAL_DOTM_SECTION },
    settings: { ...NORMAL_DOTM_SETTINGS },
    kinsokuRules: DEFAULT_KINSOKU,
    measurer: createUniformSyntheticMeasurer(210),
    columnWidthTw: 8306
  };
}

function makeParagraph(text: string, overrides: Partial<TypoParagraph["props"]> = {}, halfPt = 21): TypoParagraph {
  const runProps = { ...NORMAL_RUN_PROPS, fontSizeHalfPt: halfPt };
  return {
    runs: text ? [{ text, props: runProps }] : [],
    props: { ...NORMAL_PARAGRAPH_PROPS, ...overrides },
    markProps: runProps
  };
}

describe("Office-R1-01 & R1-02: Grid Char Pitch Floor & Centered Heading", () => {
  it("keeps centered heading symmetric and floors A4 28/39 char grid pitch without overflow", () => {
    const env = createBaseEnv();
    const cleanCentered = layoutTypoParagraph(makeParagraph("会议纪要", { jc: "center", indFirstLineTw: 0 }), env);
    const indentedCentered = layoutTypoParagraph(makeParagraph("会议纪要", { jc: "center", indFirstLineTw: 420 }), env);
    expect(indentedCentered.lines[0].leftTw + indentedCentered.lines[0].glyphs[0].xTw).toBe(
      cleanCentered.lines[0].leftTw + cleanCentered.lines[0].glyphs[0].xTw
    );
    expect(toStyleCssMap(findStyleDefinitionById("heading1")!)["text-indent"]).toBe("0pt");

    expect(computeCharGridPitchTw(8306, 28)).toBe(296);
    expect(28 * computeCharGridPitchTw(8306, 28)).toBeLessThanOrEqual(8306);
    expect(computeCharGridPitchTw(8306, 39)).toBe(212);
    expect(39 * computeCharGridPitchTw(8306, 39)).toBeLessThanOrEqual(8306);

    const setup28 = { ...createDefaultPageSetupState(), gridMode: "linesAndChars" as const, charsPerLine: 28 };
    const grid28 = toTypoDocGrid(setup28);
    expect(computeGridCharPitchTw(setup28)).toBe(296);
    expect(resolveCharPitchTw({ ...NORMAL_DOTM_SECTION, docGrid: grid28 }, 8400)).toBe(300);

    const env28: TypoLayoutEnvironment = { ...env, section: { ...NORMAL_DOTM_SECTION, docGrid: grid28 } };
    expect(layoutTypoParagraph(makeParagraph("公".repeat(28), {}, 32), env28).lines.length).toBe(1);
    const grid39 = toTypoDocGrid({ ...createDefaultPageSetupState(), gridMode: "linesAndChars", charsPerLine: 39 });
    const env39: TypoLayoutEnvironment = { ...env, section: { ...NORMAL_DOTM_SECTION, docGrid: grid39 } };
    expect(layoutTypoParagraph(makeParagraph("字".repeat(39)), env39).lines.length).toBe(1);
  });
});

describe("Office-R1-11 & R1-13: Right Tab Opening Punctuation & Soft-Wrap Kerning", () => {
  it("does not mis-wrap right-aligned tab followed by fullwidth opening paren", () => {
    const env = createBaseEnv();
    const pageTagPara = makeParagraph("第一章 总则\t（第1页）", {
      jc: "left",
      tabStops: [{ posTw: 8306, align: "right", leader: "dotted" }]
    });
    const layout = layoutTypoParagraph(pageTagPara, env);
    expect(layout.lines.length).toBe(1);
    const glyphs = layout.lines[0].glyphs;
    const lastGlyph = glyphs[glyphs.length - 1];
    expect(lastGlyph.xTw + lastGlyph.widthTw).toBeCloseTo(8306, 0);

    const rightSpacePara = makeParagraph("落款人   ", { jc: "right" });
    const pages = paginateTypoFlow([{ kind: "paragraph", paragraph: rightSpacePara }], env);
    const viewIdx = buildTypoViewIndex(pages, env);
    expect(lineCaretX(viewIdx, viewIdx.lines[0], 6)).toBeLessThanOrEqual(8306);

    const narrowLayout = layoutTypoParagraph(makeParagraph("甲乙丙丁戊“引用文字”"), { ...env, columnWidthTw: 1050 });
    expect(narrowLayout.lines[1].glyphs[0].text).toBe("“");
    expect(narrowLayout.lines[1].glyphs[0].drawOffsetTw).toBe(-105);
  });
});

describe("Office-R1-10 & R1-16: Unequal Columns Emitted Offset, Trailing <br> & 425tw Spacing", () => {
  it("preserves cumulative lineIndex across unequal columns without repeating first-line marker", () => {
    expect(DEFAULT_COLUMN_SPACING_TW).toBe(425);
    expect(buildPresetColumns("two", 8306, false).spacingsTw).toEqual([425]);

    const baseEnv = createBaseEnv();
    const unequalEnv: TypoLayoutEnvironment = {
      ...baseEnv,
      section: { ...NORMAL_DOTM_SECTION, pageHeightTw: 4600, marginTopTw: 1800, marginBottomTw: 1800 },
      columnWidthTw: 2100,
      columns: { widthsTw: [2100, 5781], spacingsTw: [425], hasLineBetween: false }
    };
    const listedPara: TypoParagraph = {
      ...makeParagraph("一二三四五六七八九十".repeat(6)),
      listMarker: { text: "1.", props: { ...NORMAL_RUN_PROPS } }
    };
    const pages = paginateTypoFlow([{ kind: "paragraph", paragraph: listedPara }], unequalEnv);
    const lineItems = pages[0].items.filter((it): it is Extract<typeof it, { kind: "line" }> => it.kind === "line");
    const firstFlags = lineItems.filter((it) => it.isParagraphFirstLine);
    expect(firstFlags.length).toBe(1);
    expect(lineItems.map((it) => it.lineIndex)).toEqual(lineItems.map((_, idx) => idx));

    const brPara = makeParagraph(`${"甲".repeat(30)}\n`);
    const brPages = paginateTypoFlow([{ kind: "paragraph", paragraph: brPara }], unequalEnv);
    const allBrLines = brPages.flatMap((pg) => pg.items).filter((it): it is Extract<typeof it, { kind: "line" }> => it.kind === "line");
    expect(allBrLines[allBrLines.length - 1]?.line.glyphs.length).toBe(0);
  });
});

describe("Office-R1-A: Unequal Column Multi-Run charOffset Remap Order", () => {
  it("preserves baseCharOffsets before remapping runIndex across unequal columns", () => {
    const baseEnv = createBaseEnv();
    const runProps = { ...NORMAL_RUN_PROPS, fontSizeHalfPt: 21 };
    const multiRunPara: TypoParagraph = {
      runs: [
        { text: "甲乙丙", props: runProps },
        { text: "丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥", props: runProps }
      ],
      props: { ...NORMAL_PARAGRAPH_PROPS },
      markProps: runProps
    };
    const narrowUnequalEnv: TypoLayoutEnvironment = {
      ...baseEnv,
      section: { ...NORMAL_DOTM_SECTION, pageHeightTw: 3920, marginTopTw: 1800, marginBottomTw: 1800 },
      columnWidthTw: 1050,
      columns: { widthsTw: [1050, 4200], spacingsTw: [425], hasLineBetween: false }
    };
    const multiPages = paginateTypoFlow([{ kind: "paragraph", paragraph: multiRunPara }], narrowUnequalEnv);
    const multiLines = multiPages[0].items.filter((it): it is Extract<typeof it, { kind: "line" }> => it.kind === "line");
    const col1FirstLine = multiLines.find((it) => it.columnIndex === 1)!;
    expect(col1FirstLine.line.glyphs[0].text).toBe("己");
    expect(col1FirstLine.line.glyphs[0].runIndex).toBe(1);
    expect(col1FirstLine.line.glyphs[0].charOffset).toBe(2);
  });
});

describe("Office-R1-14 & R1-15: Outline Presets & Chinese Angle-Bracket Font Shortcuts", () => {
  it("calibrates officelist.cfg followWith and supports Mod+Shift+《/》 font scaling", () => {
    expect(ORIGINAL_OUTLINE_PRESETS[0].levels[0].followWith).toBe("none");
    expect(ORIGINAL_OUTLINE_PRESETS[8].levels[1].followWith).toBe("tab");
    const origNav = globalThis.navigator;
    Object.defineProperty(globalThis, "navigator", { value: { platform: "MacIntel" }, configurable: true });
    try {
      const triggered: string[] = [];
      const dispatch = { triggerCommand: (cmd: string) => { triggered.push(cmd); return true; } };
      const shrinkEv = {
        key: "《", code: "", altKey: false, shiftKey: true, ctrlKey: false, metaKey: true,
        target: null, preventDefault() {}, stopPropagation() {}
      } as unknown as KeyboardEvent;
      const growEv = { ...shrinkEv, key: "》" } as unknown as KeyboardEvent;
      expect(handleWriterExtendedShortcut(shrinkEv, dispatch)).toBe(true);
      expect(handleWriterExtendedShortcut(growEv, dispatch)).toBe(true);
      expect(triggered).toEqual(["ShrinkFontRainbow", "GrowFontRainbow"]);
    } finally {
      Object.defineProperty(globalThis, "navigator", { value: origNav, configurable: true });
    }
  });
});

// --- Lightweight Node DOM Fixture for Engine State-Machine & XSS Parity Tests ---

function toKebabAttr(camel: string): string {
  return `data-${camel.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

function makeStyleProxy(map: Map<string, string>): Record<string, unknown> {
  return new Proxy({} as Record<string, unknown>, {
    get(_t, key: string | symbol) {
      if (typeof key !== "string") return undefined;
      if (key === "setProperty") return (k: string, propVal: string) => (propVal === "" ? map.delete(k) : map.set(k, String(propVal)));
      if (key === "getPropertyValue") return (k: string) => map.get(k) ?? "";
      if (key === "removeProperty") return (k: string) => map.delete(k);
      if (key === "cssText") return Array.from(map.entries()).map(([k, propVal]) => `${k}:${propVal}`).join(";");
      const kb = key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
      return map.get(kb) ?? map.get(key) ?? "";
    },
    set(_t, key: string | symbol, val: string) {
      if (typeof key !== "string") return true;
      if (key === "cssText") {
        map.clear();
        String(val).split(";").forEach((pair) => {
          const idx = pair.indexOf(":");
          if (idx > 0) map.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
        });
        return true;
      }
      const kb = key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
      if (val === "") map.delete(kb);
      else map.set(kb, String(val));
      return true;
    }
  });
}

function matchSingleSelector(el: MiniNode, rawSel: string): boolean {
  let sel = rawSel.trim();
  if (!sel || el.nodeType !== 1) return false;
  for (const notHit of sel.matchAll(/:not\(([^)]+)\)/g)) {
    if (matchSingleSelector(el, notHit[1])) return false;
  }
  sel = sel.replace(/:not\([^)]*\)/g, "");
  for (const attrHit of sel.matchAll(/\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g)) {
    const val = el.getAttribute(attrHit[1].trim());
    if (val === null || (attrHit[2] !== undefined && val !== attrHit[2])) return false;
  }
  sel = sel.replace(/\[[^\]]+\]/g, "");
  const idHit = sel.match(/#([A-Za-z0-9_-]+)/);
  if (idHit && el.id !== idHit[1]) return false;
  sel = sel.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const clsHit of sel.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!el.className.split(/\s+/).includes(clsHit[1])) return false;
  }
  sel = sel.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !sel || sel === "*" || el.tagName.toLowerCase() === sel.toLowerCase();
}

function matchSelectorChain(el: MiniNode, selector: string, scopeRoot?: MiniNode): boolean {
  if (selector.includes(",")) return selector.split(",").some((part) => matchSelectorChain(el, part, scopeRoot));
  const trimmed = selector.trim();
  if (trimmed.startsWith(":scope >")) {
    return el.parentNode === scopeRoot && matchSingleSelector(el, trimmed.slice(8));
  }
  const parts = trimmed.split(/\s+/).filter((partStr) => partStr !== ">");
  if (!matchSingleSelector(el, parts[parts.length - 1])) return false;
  let cur = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cur && !matchSingleSelector(cur, parts[i])) cur = cur.parentElement;
    if (!cur) return false;
    cur = cur.parentElement;
  }
  return true;
}

class MiniNode {
  public static readonly ELEMENT_NODE = 1;
  public static readonly TEXT_NODE = 3;
  public nodeType: number;
  public tagName: string;
  public nodeValue: string | null = null;
  public id = "";
  public className = "";
  public rowSpan = 1;
  public colSpan = 1;
  public files: Array<{ name: string }> | null = null;
  public parentNode: MiniNode | null = null;
  public childNodes: MiniNode[] = [];
  public readonly attrs = new Map<string, string>();
  public readonly styleMap = new Map<string, string>();
  public readonly style: Record<string, unknown>;
  public readonly dataset: Record<string, string | undefined>;
  public readonly classList = {
    add: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      names.forEach((clsName) => { if (clsName) set.add(clsName); });
      this.className = Array.from(set).join(" ");
    },
    remove: (...names: string[]) => {
      const drop = new Set(names);
      this.className = this.className.split(/\s+/).filter((clsName) => clsName && !drop.has(clsName)).join(" ");
    },
    contains: (cls: string) => this.className.split(/\s+/).includes(cls),
    toggle: (cls: string, force?: boolean) => {
      const has = this.className.split(/\s+/).includes(cls);
      const next = force ?? !has;
      if (next && !has) this.className = `${this.className} ${cls}`.trim();
      if (!next && has) this.className = this.className.split(/\s+/).filter((clsName) => clsName && clsName !== cls).join(" ");
      return next;
    }
  };
  private readonly handlers = new Map<string, Array<(ev: unknown) => void>>();

  public constructor(tag: string, nodeType = 1) {
    this.nodeType = nodeType;
    this.tagName = tag.toUpperCase();
    this.style = makeStyleProxy(this.styleMap);
    this.dataset = new Proxy({} as Record<string, string | undefined>, {
      get: (_t, k: string | symbol) => (typeof k === "string" ? this.attrs.get(toKebabAttr(k)) : undefined),
      set: (_t, k: string | symbol, attrVal: string | undefined) => {
        if (typeof k === "string") {
          if (attrVal === undefined) this.attrs.delete(toKebabAttr(k));
          else this.attrs.set(toKebabAttr(k), String(attrVal));
        }
        return true;
      },
      deleteProperty: (_t, k: string | symbol) => {
        if (typeof k === "string") this.attrs.delete(toKebabAttr(k));
        return true;
      }
    });
  }

  public get parentElement(): MiniNode | null {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }
  public get children(): MiniNode[] {
    return this.childNodes.filter((childNode) => childNode.nodeType === 1);
  }
  public get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  public get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  public get firstElementChild(): MiniNode | null {
    return this.children[0] ?? null;
  }
  public get nextSibling(): MiniNode | null {
    const siblings = this.parentNode?.childNodes ?? [];
    const idx = siblings.indexOf(this);
    return idx >= 0 ? (siblings[idx + 1] ?? null) : null;
  }
  public get previousSibling(): MiniNode | null {
    const siblings = this.parentNode?.childNodes ?? [];
    const idx = siblings.indexOf(this);
    return idx > 0 ? (siblings[idx - 1] ?? null) : null;
  }
  public get nextElementSibling(): MiniNode | null {
    for (let cur = this.nextSibling; cur; cur = cur.nextSibling) if (cur.nodeType === 1) return cur;
    return null;
  }
  public get previousElementSibling(): MiniNode | null {
    for (let cur = this.previousSibling; cur; cur = cur.previousSibling) if (cur.nodeType === 1) return cur;
    return null;
  }
  public get isConnected(): boolean {
    for (let cur: MiniNode | null = this; cur; cur = cur.parentNode) if (cur === currentMiniBody) return true;
    return false;
  }
  public get rows(): MiniNode[] {
    return this.querySelectorAll("tr").filter((tr) => tr.closest("table") === this);
  }
  public get cells(): MiniNode[] {
    return this.children.filter((childNode) => childNode.tagName === "TD" || childNode.tagName === "TH");
  }
  public get rowIndex(): number {
    const tbl = this.closest("table");
    return tbl ? tbl.rows.indexOf(this) : -1;
  }
  public get cellIndex(): number {
    return this.parentElement ? this.parentElement.cells.indexOf(this) : -1;
  }
  public get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? "";
    return this.childNodes.map((childNode) => childNode.textContent).join("");
  }
  public set textContent(val: string) {
    if (this.nodeType === 3) { this.nodeValue = val; return; }
    this.childNodes = [];
    if (val) {
      const txt = new MiniNode("#text", 3);
      txt.nodeValue = val;
      this.appendChild(txt);
    }
  }
  public get innerText(): string { return this.textContent; }
  public set innerText(val: string) { this.textContent = val; }
  public get innerHTML(): string {
    return this.childNodes.map((childNode) => serializeMiniNode(childNode)).join("");
  }
  public set innerHTML(html: string) {
    this.childNodes.forEach((childNode) => { childNode.parentNode = null; });
    this.childNodes = [];
    parseMiniHtml(this, html);
  }
  public appendChild(child: MiniNode): MiniNode {
    if (child.nodeType === 11) {
      for (const item of [...child.childNodes]) this.appendChild(item);
      return child;
    }
    child.remove();
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  public insertBefore(child: MiniNode, ref: MiniNode | null): MiniNode {
    if (!ref) return this.appendChild(child);
    if (child.nodeType === 11) {
      for (const item of [...child.childNodes]) this.insertBefore(item, ref);
      return child;
    }
    child.remove();
    const idx = this.childNodes.indexOf(ref);
    child.parentNode = this;
    if (idx >= 0) this.childNodes.splice(idx, 0, child);
    else this.childNodes.push(child);
    return child;
  }
  public remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
  public before(...nodes: MiniNode[]): void {
    if (!this.parentNode) return;
    for (const itemNode of nodes) this.parentNode.insertBefore(itemNode, this);
  }
  public after(...nodes: MiniNode[]): void {
    if (!this.parentNode) return;
    let ref = this.nextSibling;
    for (const itemNode of nodes) {
      this.parentNode.insertBefore(itemNode, ref);
      ref = itemNode.nextSibling;
    }
  }
  public replaceWith(next: MiniNode): void {
    if (!this.parentNode) return;
    this.parentNode.insertBefore(next, this);
    this.remove();
  }
  public cloneNode(deep = false): MiniNode {
    const copy = new MiniNode(this.tagName, this.nodeType);
    copy.nodeValue = this.nodeValue;
    copy.id = this.id;
    copy.className = this.className;
    copy.rowSpan = this.rowSpan;
    copy.colSpan = this.colSpan;
    this.attrs.forEach((attrVal, k) => copy.attrs.set(k, attrVal));
    this.styleMap.forEach((propVal, k) => copy.styleMap.set(k, propVal));
    if (deep) this.childNodes.forEach((childNode) => copy.appendChild(childNode.cloneNode(true)));
    return copy;
  }
  public contains(other: MiniNode | null): boolean {
    for (let cur = other; cur; cur = cur.parentNode) if (cur === this) return true;
    return false;
  }
  public matches(sel: string): boolean { return matchSelectorChain(this, sel); }
  public closest(sel: string): MiniNode | null {
    for (let cur: MiniNode | null = this.nodeType === 1 ? this : this.parentElement; cur; cur = cur.parentElement) {
      if (matchSelectorChain(cur, sel)) return cur;
    }
    return null;
  }
  public querySelectorAll(sel: string): MiniNode[] {
    const out: MiniNode[] = [];
    const walk = (curNode: MiniNode): void => {
      for (const childNode of curNode.children) {
        if (matchSelectorChain(childNode, sel, this)) out.push(childNode);
        walk(childNode);
      }
    };
    walk(this);
    return out;
  }
  public querySelector(sel: string): MiniNode | null { return this.querySelectorAll(sel)[0] ?? null; }
  public getAttribute(k: string): string | null {
    if (k === "id") return this.id || null;
    return this.attrs.get(k) ?? null;
  }
  public setAttribute(k: string, attrVal: string): void {
    if (k === "id") { this.id = attrVal; return; }
    if (k === "style") { this.style.cssText = attrVal; return; }
    this.attrs.set(k, attrVal);
  }
  public removeAttribute(k: string): void {
    if (k === "id") { this.id = ""; return; }
    this.attrs.delete(k);
  }
  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.handlers.get(type) ?? [];
    arr.push(fn);
    this.handlers.set(type, arr);
  }
  public dispatchEvent(ev: { type: string }): boolean {
    (this.handlers.get(ev.type) ?? []).forEach((fn) => fn(ev));
    return true;
  }
  public append(...nodes: MiniNode[]): void {
    for (const childNode of nodes) this.appendChild(childNode);
  }
  public replaceChildren(...nodes: MiniNode[]): void {
    this.childNodes.forEach((childNode) => { childNode.parentNode = null; });
    this.childNodes = [];
    this.append(...nodes);
  }
  public scrollIntoView(): void {}
  public getContext(): { font: string; measureText: (txt: string) => { width: number; fontBoundingBoxAscent: number; fontBoundingBoxDescent: number } } {
    return {
      font: "",
      measureText: (txt: string) => ({ width: Math.max(12, txt.length * 14), fontBoundingBoxAscent: 80, fontBoundingBoxDescent: 20 })
    };
  }
  public get outerHTML(): string {
    return serializeMiniNode(this);
  }
  public focus(): void {}
  public click(): void { lastCreatedInput = this; }
  public getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 0, top: 0, right: 200, bottom: 30, width: 200, height: 30 };
  }
}

let currentMiniBody: MiniNode | null = null;
let lastCreatedInput: MiniNode | null = null;

function decodeEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function serializeMiniNode(node: MiniNode): string {
  if (node.nodeType === 3) {
    return (node.nodeValue ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  const tag = node.tagName.toLowerCase();
  const attrParts: string[] = [];
  if (node.styleMap.size > 0) attrParts.push(`style="${String(node.style.cssText)}"`);
  node.attrs.forEach((attrVal, k) => attrParts.push(`${k}="${attrVal}"`));
  const open = attrParts.length > 0 ? `<${tag} ${attrParts.join(" ")}` : `<${tag}`;
  if (tag === "br" || tag === "img") return `${open}/>`;
  return `${open}>${node.childNodes.map(serializeMiniNode).join("")}</${tag}>`;
}

function parseMiniHtml(root: MiniNode, html: string): void {
  const tokenRe = /<\/?([a-zA-Z0-9]+)(\s[^>]*)?\/?>|([^<]+)/g;
  const stack: MiniNode[] = [root];
  for (const hit of html.matchAll(tokenRe)) {
    const full = hit[0];
    if (hit[3] !== undefined) {
      const txt = new MiniNode("#text", 3);
      txt.nodeValue = decodeEntities(hit[3]);
      stack[stack.length - 1].appendChild(txt);
      continue;
    }
    const tag = hit[1].toLowerCase();
    if (full.startsWith("</")) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const el = new MiniNode(tag, 1);
    for (const attr of (hit[2] ?? "").matchAll(/([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?/g)) {
      el.setAttribute(attr[1], attr[2] ?? "");
    }
    stack[stack.length - 1].appendChild(el);
    if (!full.endsWith("/>") && tag !== "br" && tag !== "img") stack.push(el);
  }
}

function linearLeafPoints(root: MiniNode): MiniNode[] {
  const list: MiniNode[] = [];
  const walk = (curNode: MiniNode): void => {
    list.push(curNode);
    curNode.childNodes.forEach(walk);
  };
  walk(root);
  return list;
}

function resolveMiniBoundaryPoint(node: MiniNode, offset: number): { refNode: MiniNode; subOff: number } {
  if (node.nodeType === 3) return { refNode: node, subOff: offset };
  if (offset < node.childNodes.length) return { refNode: node.childNodes[offset], subOff: -1 };
  const sub = linearLeafPoints(node);
  const tail = sub[sub.length - 1] ?? node;
  return { refNode: tail, subOff: tail.nodeType === 3 ? (tail.nodeValue ?? "").length + 1 : 1 };
}

class MiniRange {
  public startContainer: MiniNode;
  public startOffset = 0;
  public endContainer: MiniNode;
  public endOffset = 0;
  public constructor(defaultRoot: MiniNode) {
    this.startContainer = defaultRoot;
    this.endContainer = defaultRoot;
  }
  public get collapsed(): boolean {
    return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
  }
  public get commonAncestorContainer(): MiniNode {
    for (let cur: MiniNode | null = this.startContainer; cur; cur = cur.parentNode) {
      if (cur.contains(this.endContainer)) return cur;
    }
    return this.startContainer;
  }
  public setStart(node: MiniNode, offset: number): void { this.startContainer = node; this.startOffset = offset; }
  public setEnd(node: MiniNode, offset: number): void { this.endContainer = node; this.endOffset = offset; }
  public setStartBefore(node: MiniNode): void {
    if (!node.parentNode) return;
    this.setStart(node.parentNode, node.parentNode.childNodes.indexOf(node));
  }
  public setEndAfter(node: MiniNode): void {
    if (!node.parentNode) return;
    this.setEnd(node.parentNode, node.parentNode.childNodes.indexOf(node) + 1);
  }
  public selectNodeContents(node: MiniNode): void {
    const len = node.nodeType === 3 ? (node.nodeValue ?? "").length : node.childNodes.length;
    this.setStart(node, 0);
    this.setEnd(node, len);
  }
  public collapse(toStart = false): void {
    if (toStart) this.setEnd(this.startContainer, this.startOffset);
    else this.setStart(this.endContainer, this.endOffset);
  }
  public cloneRange(): MiniRange {
    const copy = new MiniRange(this.startContainer);
    copy.setStart(this.startContainer, this.startOffset);
    copy.setEnd(this.endContainer, this.endOffset);
    return copy;
  }
  public comparePoint(targetNode: MiniNode, targetOffset: number): number {
    if (targetNode === this.startContainer) return Math.sign(targetOffset - this.startOffset);
    const order = linearLeafPoints(currentMiniBody ?? this.commonAncestorContainer);
    const startRef = resolveMiniBoundaryPoint(this.startContainer, this.startOffset);
    const targetRef = resolveMiniBoundaryPoint(targetNode, targetOffset);
    const startIdx = order.indexOf(startRef.refNode);
    const targetIdx = order.indexOf(targetRef.refNode);
    if (targetIdx !== startIdx) return Math.sign(targetIdx - startIdx);
    if (startRef.subOff === -1 && targetRef.subOff === 0) return 0;
    if (targetRef.subOff === -1 && startRef.subOff === 0) return 0;
    return Math.sign(targetRef.subOff - startRef.subOff);
  }
  public intersectsNode(candidate: MiniNode): boolean {
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 1) {
      const slice = this.startContainer.childNodes.slice(this.startOffset, this.endOffset);
      return slice.some((item) => item === candidate || item.contains(candidate) || candidate.contains(item));
    }
    const anc = this.commonAncestorContainer;
    if (!anc.contains(candidate) && !candidate.contains(anc)) return false;
    const order = linearLeafPoints(currentMiniBody ?? anc);
    const sIdx = order.indexOf(this.startContainer);
    const eIdx = order.indexOf(this.endContainer);
    const cIdx = order.indexOf(candidate);
    if (sIdx < 0 || eIdx < 0 || cIdx < 0) return anc.contains(candidate);
    const cEnd = cIdx + linearLeafPoints(candidate).length - 1;
    return cEnd >= Math.min(sIdx, eIdx) && cIdx <= Math.max(sIdx, eIdx);
  }
  public toString(): string { return this.cloneContents().textContent; }
  public cloneContents(): MiniNode { return sliceMiniRange(this, false); }
  public extractContents(): MiniNode { return sliceMiniRange(this, true); }
  public deleteContents(): void { sliceMiniRange(this, true); }
}

function sliceSameContainerMiniRange(rng: MiniRange, frag: MiniNode, remove: boolean): MiniNode {
  if (rng.startContainer.nodeType === 3) {
    const full = rng.startContainer.nodeValue ?? "";
    const mid = full.slice(rng.startOffset, rng.endOffset);
    if (remove) {
      rng.startContainer.nodeValue = full.slice(0, rng.startOffset) + full.slice(rng.endOffset);
      rng.setEnd(rng.startContainer, rng.startOffset);
    }
    if (mid) { const txtNode = new MiniNode("#text", 3); txtNode.nodeValue = mid; frag.appendChild(txtNode); }
    return frag;
  }
  const picked = rng.startContainer.childNodes.slice(rng.startOffset, rng.endOffset);
  picked.forEach((childNode) => frag.appendChild(remove ? childNode : childNode.cloneNode(true)));
  if (remove) rng.setEnd(rng.startContainer, rng.startOffset);
  return frag;
}

function sliceMiniRange(rng: MiniRange, remove: boolean): MiniNode {
  const frag = new MiniNode("#fragment", 11);
  if (rng.collapsed) return frag;
  if (rng.startContainer === rng.endContainer) {
    return sliceSameContainerMiniRange(rng, frag, remove);
  }
  if (rng.startContainer.nodeType === 3 && rng.endContainer.nodeType === 1 && rng.endContainer.contains(rng.startContainer)) {
    const full = rng.startContainer.nodeValue ?? "";
    const tailTxt = full.slice(rng.startOffset);
    if (remove) rng.startContainer.nodeValue = full.slice(0, rng.startOffset);
    if (tailTxt) { const txtNode = new MiniNode("#text", 3); txtNode.nodeValue = tailTxt; frag.appendChild(txtNode); }
    let cur: MiniNode | null = rng.startContainer;
    while (cur && cur !== rng.endContainer) {
      let sib = cur.nextSibling;
      while (sib && (cur.parentNode !== rng.endContainer || rng.endContainer.childNodes.indexOf(sib) < rng.endOffset)) {
        const nextSib = sib.nextSibling;
        frag.appendChild(remove ? sib : sib.cloneNode(true));
        sib = nextSib;
      }
      cur = cur.parentNode;
    }
    if (remove) rng.collapse(true);
    return frag;
  }
  if (rng.startContainer.nodeType === 1 && rng.endContainer.nodeType === 3 && rng.startContainer.contains(rng.endContainer)) {
    const headTxt = (rng.endContainer.nodeValue ?? "").slice(0, rng.endOffset);
    if (headTxt) { const txtNode = new MiniNode("#text", 3); txtNode.nodeValue = headTxt; frag.appendChild(txtNode); }
    return frag;
  }
  return frag;
}

const savedGlobals = new Map<string, unknown>();

function createTreeWalkerForMini(root: MiniNode): { nextNode: () => MiniNode | null } {
  const nodes = linearLeafPoints(root).slice(1);
  let cursorIdx = 0;
  return {
    nextNode: () => (cursorIdx < nodes.length ? nodes[cursorIdx++] : null)
  };
}

function makeTagGuardClass(expectedTag: string): unknown {
  return {
    [Symbol.hasInstance]: (inst: unknown): boolean => inst instanceof MiniNode && inst.tagName === expectedTag
  };
}

function buildMiniDocObject(body: MiniNode, execLog: string[]) {
  return {
    body,
    fonts: { add() {} },
    activeElement: null as MiniNode | null,
    createElement: (tag: string) => new MiniNode(tag, 1),
    createTextNode: (txt: string) => { const txtNode = new MiniNode("#text", 3); txtNode.nodeValue = txt; return txtNode; },
    createDocumentFragment: () => new MiniNode("#fragment", 11),
    createRange: () => new MiniRange(body),
    createTreeWalker: (rootNode: MiniNode) => createTreeWalkerForMini(rootNode),
    getElementById: (id: string) => (id === body.id ? body : body.querySelector(`#${id}`)),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    contains: (targetNode: MiniNode) => body.contains(targetNode),
    execCommand: (cmd: string) => { execLog.push(cmd); return true; },
    addEventListener() {},
    removeEventListener() {}
  };
}

function createMiniSelectionObject(body: MiniNode) {
  let activeRanges: MiniRange[] = [];
  return {
    get rangeCount() { return activeRanges.length; },
    get anchorNode() { return activeRanges[0]?.startContainer ?? null; },
    get anchorOffset() { return activeRanges[0]?.startOffset ?? 0; },
    get focusNode() { return activeRanges[0]?.endContainer ?? null; },
    get focusOffset() { return activeRanges[0]?.endOffset ?? 0; },
    getRangeAt(i: number) { return activeRanges[i]; },
    removeAllRanges() { activeRanges = []; },
    addRange(rngItem: MiniRange) { activeRanges = [rngItem]; },
    setBaseAndExtent(anchorNode: MiniNode, anchorOff: number, focusNode: MiniNode, focusOff: number) {
      const nextRng = new MiniRange(body);
      nextRng.setStart(anchorNode, anchorOff);
      nextRng.setEnd(focusNode, focusOff);
      activeRanges = [nextRng];
    },
    modify() {}
  };
}

class MiniDomRect {
  public readonly left: number;
  public readonly top: number;
  public readonly width: number;
  public readonly height: number;
  public readonly right: number;
  public readonly bottom: number;
  public constructor(leftPos = 0, topPos = 0, widthPx = 0, heightPx = 0) {
    this.left = leftPos;
    this.top = topPos;
    this.width = widthPx;
    this.height = heightPx;
    this.right = leftPos + widthPx;
    this.bottom = topPos + heightPx;
  }
}

function installMiniDomGlobals(winObj: unknown, docObj: unknown): void {
  Object.assign(globalThis, {
    window: winObj, document: docObj, Element: MiniNode, HTMLElement: MiniNode,
    HTMLTableElement: makeTagGuardClass("TABLE"), HTMLTableRowElement: makeTagGuardClass("TR"),
    HTMLTableCellElement: { [Symbol.hasInstance]: (inst: unknown) => inst instanceof MiniNode && (inst.tagName === "TD" || inst.tagName === "TH") },
    HTMLBRElement: makeTagGuardClass("BR"), HTMLInputElement: makeTagGuardClass("INPUT"), Node: MiniNode,
    NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4 }, DOMRect: MiniDomRect,
    FontFace: class { public load(): Promise<void> { return Promise.resolve(); } },
    MutationObserver: class { public observe(): void {} public disconnect(): void {} public takeRecords(): never[] { return []; } },
    CSS: { escape: (rawVal: string) => rawVal },
    Event: class { public type: string; public constructor(tp: string) { this.type = tp; } }
  });
}

function installMiniDom(): { pageEl: HTMLElement; sel: Selection; execLog: string[] } {
  const keys = [
    "window", "document", "Element", "HTMLElement", "HTMLTableElement", "HTMLTableRowElement",
    "HTMLTableCellElement", "HTMLBRElement", "HTMLInputElement", "Node", "NodeFilter", "DOMRect", "FontFace", "Event", "MutationObserver", "CSS"
  ];
  keys.forEach((k) => { if (!savedGlobals.has(k)) savedGlobals.set(k, (globalThis as Record<string, unknown>)[k]); });
  const body = new MiniNode("body", 1);
  currentMiniBody = body;
  const page = new MiniNode("div", 1);
  page.id = "wo-writer-active-page";
  body.appendChild(page);
  const execLog: string[] = [];
  const selObj = createMiniSelectionObject(body);
  const docObj = buildMiniDocObject(body, execLog);
  const winObj = {
    document: docObj, getSelection: () => selObj, getComputedStyle: (el: MiniNode) => el.style,
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => undefined, addEventListener() {}, removeEventListener() {},
    setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis)
  };
  installMiniDomGlobals(winObj, docObj);
  return { pageEl: page as unknown as HTMLElement, sel: selObj as unknown as Selection, execLog };
}

afterEach(() => {
  setSavedWriterRange(null);
  savedGlobals.forEach((val, key) => {
    if (val === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = val;
  });
  savedGlobals.clear();
  currentMiniBody = null;
  lastCreatedInput = null;
});

describe("Office-R4-07 XSS & Media Guard: DropCap Entity Escape & Disconnected Page", () => {
  it("escapes firstChar and restText in applyDropCapToFirstParagraph and guards disconnected media insert", () => {
    const { pageEl, sel } = installMiniDom();
    pageEl.innerHTML = "<p>&lt;script&gt;&lt;img src=x onerror=alert(1)&gt;</p>";
    const para = pageEl.querySelector("p")!;
    const rng = document.createRange();
    rng.selectNodeContents(para);
    rng.collapse(true);
    sel.addRange(rng);

    expect(applyDropCapToFirstParagraph(pageEl)).toBe(true);
    expect(para.querySelectorAll("img").length).toBe(0);
    expect(para.querySelectorAll("script").length).toBe(0);
    expect(para.innerHTML).toContain("&lt;img src=x onerror=alert(1)&gt;");

    const detachedPage = document.createElement("div");
    detachedPage.innerHTML = "<p>Detached</p>";
    insertMediaIntoWriter(detachedPage, true);
    if (lastCreatedInput) {
      lastCreatedInput.files = [{ name: "audio.mp3" }];
      lastCreatedInput.dispatchEvent({ type: "change" });
    }
    expect(detachedPage.querySelectorAll("audio").length).toBe(0);
  });
});

describe("Office-R1-05: 2D Logical Table Rect Delete & onBeforeMutate", () => {
  it("clears only 2D logical rect cells and invokes onBeforeMutate before DOM mutation", () => {
    const { pageEl, sel } = installMiniDom();
    pageEl.innerHTML = "<table><tr><td>C00</td><td>C01</td><td>C02<br/></td></tr><tr><td>C10</td><td>C11</td><td>C12</td></tr></table>";
    const tbl = pageEl.querySelector("table")!;
    const c00 = tbl.rows[0].cells[0];
    const c02 = tbl.rows[0].cells[2];
    const c11 = tbl.rows[1].cells[1];
    let snapshotAtBeforeMutate = "";
    const rngRect = document.createRange();
    rngRect.setStart(c00, 0);
    rngRect.setEnd(c11, 1);
    sel.addRange(rngRect);
    const out = tryHandleStructuredWriterDelete(pageEl, sel, true, false, () => {
      snapshotAtBeforeMutate = c00.textContent ?? "";
    });
    expect(out).toBe("mutated");
    expect(snapshotAtBeforeMutate).toBe("C00");
    expect(c00.innerHTML).toBe("<br/>");
    expect(c11.innerHTML).toBe("<br/>");
    expect(c02.textContent).toBe("C02");
    expect(tbl.querySelectorAll("[data-wo-cell-selected]").length).toBe(0);
  });
});

describe("Office-R1-06 & R1-08: Cell End <br>, Adjacent Table Seam & Watermark Leading Table", () => {
  it("blocks cell-end Delete with trailing <br>, protects table seams, and inserts above watermarked table", () => {
    const { pageEl, sel } = installMiniDom();
    pageEl.innerHTML = "<div data-wo-watermark='1'>WM</div><table><tr><td>C00</td><td>C02<br/></td></tr></table><p>Tail</p>";
    const tbl = pageEl.querySelector("table")!;
    const c00 = tbl.rows[0].cells[0];
    const c02 = tbl.rows[0].cells[1];
    const endRng = document.createRange();
    endRng.setStart(c02.firstChild!, 3);
    endRng.collapse(true);
    expect(isCollapsedRangeAtContainerEnd(endRng, c02)).toBe(true);
    sel.addRange(endRng);
    expect(tryHandleStructuredWriterDelete(pageEl, sel, true, false)).toBe("blocked");

    const startCellRng = document.createRange();
    startCellRng.setStart(c00, 0);
    startCellRng.collapse(true);
    sel.removeAllRanges();
    sel.addRange(startCellRng);
    expect(tryInsertParagraphAboveLeadingTable(pageEl, sel)).not.toBeNull();

    const tailPara = pageEl.querySelectorAll("p")[1]!;
    const seamBackRng = document.createRange();
    seamBackRng.setStart(tailPara.firstChild!, 0);
    seamBackRng.collapse(true);
    sel.removeAllRanges();
    sel.addRange(seamBackRng);
    expect(tryHandleStructuredWriterDelete(pageEl, sel, false, false)).toBe("blocked");
  });
});

describe("Office-R1-09 & R1-14: List Presets & Sub-Level Hanging Position", () => {
  it("resolves cnparen/fullparen/star lists and updates sub-level numberPositionTw and markers", () => {
    const { pageEl, sel } = installMiniDom();
    pageEl.innerHTML = "<p>Item 1</p><p>Item 2</p>";
    const rng = document.createRange();
    rng.selectNodeContents(pageEl.querySelector("p")!);
    sel.addRange(rng);

    applyWoListCommand(pageEl, "numbering_cnparen", "cnparen", "（一）");
    expect(pageEl.querySelector("ol")?.dataset.woList).toBe("num-cn-fullparen");
    applyWoListCommand(pageEl, "numbering_fullparen", "fullparen", "(1)");
    const ol = pageEl.querySelector("ol")!;
    expect(ol.dataset.woList).toBe("num-both-paren");
    expect(ol.dataset.woNumberPositionTw).toBe("0");

    const li = ol.querySelector("li")!;
    const liRng = document.createRange();
    liRng.selectNodeContents(li);
    sel.removeAllRanges();
    sel.addRange(liRng);
    applyWoListCommand(pageEl, "changelistlevel_2", "2");
    expect(li.dataset.woNumberPositionTw).toBe("420");
    expect(li.dataset.woListMarker).toBe("a.");
    applyWoListCommand(pageEl, "bullet_star", "star", "★");
    expect(pageEl.querySelector("ul")?.dataset.woList).toBe("bullet-star");
  });
});

describe("Office-R1-01, R1-03 & R1-12: Multi-Block Style, Indentation Newline Enter & Row-0 Table Split", () => {
  it("converts multi-block selection with LI unwrap, enforces indent exclusivity, and splits table row 0", () => {
    const { pageEl, sel } = installMiniDom();
    pageEl.innerHTML = "<ul><li>List A</li></ul><p style='text-indent:24pt'><span style='font-size:26pt;font-weight:700'>Para B</span></p>";
    const linkedPreset = ORIGINAL_OUTLINE_PRESETS.find((preset) => preset.levels[0]?.linkedHeadingLevel === 1)!;
    pageEl.dataset.woHeadingOutlineSpec = JSON.stringify(linkedPreset.levels);
    const allRng = document.createRange();
    allRng.setStart(pageEl, 0);
    allRng.setEnd(pageEl, pageEl.childNodes.length);
    sel.addRange(allRng);
    applyStyleDefinitionToPage(pageEl, findStyleDefinitionById("heading1")!);
    expect(pageEl.querySelectorAll("h1").length).toBe(2);
    expect(pageEl.querySelectorAll("h1")[1]?.querySelectorAll("span").length).toBe(0);
    expect(pageEl.querySelector("h1")?.dataset.woHeadingMarker).toBeTruthy();

    const customSt = registerCustomStyle({ ...findStyleDefinitionById("normal")!, name: "ExclIndentTest", firstLineTw: 420 });
    const updatedSt = updateRegisteredStyle(customSt.id, { hangingTw: 420 })!;
    expect(updatedSt.firstLineTw).toBeUndefined();
    expect(toStyleCssMap(updatedSt)["text-indent"]).toBe("-21pt");

    pageEl.innerHTML = "<h1>Title\n  </h1>";
    const h1 = pageEl.querySelector("h1")!;
    const enterRng = document.createRange();
    enterRng.setStart(h1.firstChild!, 5);
    enterRng.collapse(true);
    sel.removeAllRanges();
    sel.addRange(enterRng);
    expect(tryHandleStructuredWriterEnter(pageEl, sel)).toBe(true);
    expect(h1.nextElementSibling?.tagName).toBe("P");

    pageEl.innerHTML = "<table><tr><td>R0</td></tr><tr><td>R1</td></tr></table>";
    focusWriterObjectFromPageView(pageEl, pageEl.querySelector("td")!);
    expect(applyContextualObjectCommand(pageEl, "splittable")).toBe(true);
    expect(pageEl.firstElementChild?.tagName).toBe("P");
    markTableRectSelectionBetweenCells(pageEl.querySelector("table")!, null, null);
    refreshWriterListContainerDom(null);
  });
});

function verifyStructuredEnterBeforeMutateOrder(): void {
  const { pageEl, sel } = installMiniDom();
  const capturedSnapshots: string[] = [];
  pageEl.innerHTML = "<table><tr><td>Cell0</td></tr></table>";
  const td0 = pageEl.querySelector("td")!;
  const tblRng = document.createRange();
  tblRng.setStart(td0, 0);
  tblRng.collapse(true);
  sel.addRange(tblRng);
  expect(tryHandleStructuredWriterEnter(pageEl, sel, () => capturedSnapshots.push(pageEl.firstElementChild?.tagName ?? ""))).toBe(true);
  expect(capturedSnapshots[0]).toBe("TABLE");
  expect(pageEl.firstElementChild?.tagName).toBe("P");

  pageEl.innerHTML = "<ul><li>AlphaBeta</li></ul>";
  const liNode = pageEl.querySelector("li")!;
  const liRng = document.createRange();
  liRng.setStart(liNode.firstChild!, 5);
  liRng.collapse(true);
  sel.removeAllRanges();
  sel.addRange(liRng);
  expect(tryHandleStructuredWriterEnter(pageEl, sel, () => capturedSnapshots.push(String(pageEl.querySelectorAll("li").length)))).toBe(true);
  expect(capturedSnapshots[1]).toBe("1");
  expect(pageEl.querySelectorAll("li").length).toBe(2);

  pageEl.innerHTML = "<h1>HeadingTitle</h1>";
  const h1Node = pageEl.querySelector("h1")!;
  const h1Rng = document.createRange();
  h1Rng.setStart(h1Node.firstChild!, 7);
  h1Rng.collapse(true);
  sel.removeAllRanges();
  sel.addRange(h1Rng);
  expect(tryHandleStructuredWriterEnter(pageEl, sel, () => capturedSnapshots.push(String(pageEl.children.length)))).toBe(true);
  expect(capturedSnapshots[2]).toBe("1");
  expect(pageEl.children.length).toBe(2);
}

function mountTestPageViewWithHookCounters(pageEl: HTMLElement): {
  view: ReturnType<typeof createWriterTypoPageView>;
  counts: { throttled: number; raw: number };
} {
  const counts = { throttled: 0, raw: 0 };
  const view = createWriterTypoPageView(pageEl, {
    getPageSetup: () => ({ paperKey: "a4", landscape: false, marginTopTw: 1440, marginBottomTw: 1440, marginLeftTw: 1800, marginRightTw: 1800, headerTw: 850, footerTw: 992 }),
    getDecorations: () => ({ headerText: "", footerTemplate: "", headerBottomRule: false, isFirstPageDifferent: false, isOddEvenDifferent: false }),
    onSelectionChange: () => undefined,
    onObjectFocus: () => undefined,
    onContentMutated: () => undefined,
    setHeaderFooterText: () => undefined,
    onHeaderFooterEditingChange: () => undefined,
    onBeforeUserMutate: () => { counts.throttled += 1; },
    onRawBeforeUserMutate: () => { counts.raw += 1; }
  });
  document.body.appendChild(view.element);
  view.start();
  view.flushLayoutNow();
  return { view, counts };
}

function verifyPageViewRawVsThrottledUndoHooks(): void {
  const { pageEl } = installMiniDom();
  pageEl.innerHTML = "<table><tr><td>A</td></tr></table><p>正文内容</p>";
  const { view, counts } = mountTestPageViewWithHookCounters(pageEl);
  const inputArea = view.element.querySelector("textarea")!;
  const makeKey = (keyName: string, ctrlKey = false) => ({
    key: keyName, code: keyName, keyCode: 0, isComposing: false, altKey: false, shiftKey: false, ctrlKey, metaKey: ctrlKey,
    preventDefault: () => undefined, stopPropagation: () => undefined, type: "keydown"
  });
  const paraEl = pageEl.querySelector("p")!;
  view.jumpToSourceNode(paraEl);
  inputArea.dispatchEvent(makeKey("Backspace") as unknown as Event);
  expect([counts.throttled, counts.raw]).toEqual([0, 0]);

  inputArea.dispatchEvent(makeKey("ArrowRight") as unknown as Event);
  inputArea.dispatchEvent(makeKey("Backspace") as unknown as Event);
  expect([counts.throttled, counts.raw]).toEqual([1, 0]);

  inputArea.dispatchEvent(makeKey("Enter") as unknown as Event);
  inputArea.dispatchEvent(makeKey("Tab") as unknown as Event);
  inputArea.dispatchEvent(makeKey("b", true) as unknown as Event);
  inputArea.dispatchEvent(makeKey("F9") as unknown as Event);
  expect([counts.throttled, counts.raw]).toEqual([1, 4]);
  view.destroy();
}

describe("Office-R1-B: Structured Enter onBeforeMutate & PageView Raw Undo Snapshot", () => {
  it("invokes onBeforeMutate before DOM changes across all structured Enter branches", verifyStructuredEnterBeforeMutateOrder);
  it("skips blocked Backspace at table seam and routes discrete PageView actions to onRawBeforeUserMutate", verifyPageViewRawVsThrottledUndoHooks);
});
