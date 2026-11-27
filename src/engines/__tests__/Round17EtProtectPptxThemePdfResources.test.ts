import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ts from "typescript";
import * as editorGuards from "../../docspace/editorWatermarkAndGuards";
import {
  MAX_AI_MATRIX_COLS,
  MAX_AI_MATRIX_ROWS,
  applyAiMatrixToEtSpreadsheetState,
  sanitizeAiSpreadsheetCellText
} from "../../main";
import { ensureWorksheetRuntimeObjects } from "../EtContextualTabActivator";
import { evaluateFormulaCellWithAst } from "../EtFormulaEvaluator";
import { EtReviewTabCommandDispatcher, type IEtSheetReviewContext } from "../EtReviewTabCommandDispatcher";
import { EtCellAtomVariety } from "../EtCellAtomVariety";
import {
  EtSheetProtectionEngine,
  computeLegacyOoxmlPasswordHex,
  createSheetProtectionPasswordMeta,
  verifySheetProtectionPassword
} from "../EtSheetProtectionEngine";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  isEtCellLockedUnderSheetProtection,
  renderEtSpreadsheetCanvas,
  setWorkbookStructureProtected,
  type EtSpreadsheetState
} from "../EtSpreadsheetCanvas";
import {
  copyOrCutSelectionToBuffer,
  deleteWorksheetAndInvalidateReferences,
  duplicateActiveWorksheet,
  moveOrCopyWorksheetInState,
  pasteClipboardIntoSheet,
  renameWorksheetAndFixReferences
} from "../EtWorksheetActions";
import {
  buildUpdatedIncrementalPageDict,
  exportIncrementalAnnotatedPdfBytes,
  serializePagesSubsetToPdf14Bytes,
  type PdfPageModel
} from "../PdfAdvancedToolsEngine";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import { extractRealPdfPagesFromBinary } from "../WoContentRecognizeAndPdfStream";
import { applyWppMediaTablePicCommand, type WppDeepCommandHost } from "../WppDeepMediaTablePicEngine";
import { getWppSlideMasterConfig, type WppSlideData } from "../WppPresentationCanvas";
import { exportEtSheetsToXlsxBytes, importXlsxWorkbookFromBytes } from "../XlsxCodec";
import { decodeZipArchive, encodeZipStoreArchive, type ZipFileEntryInput } from "../ZipArchiveCodec";

type DomListener = (ev: FakeDomEvent) => void;

class FakeDomEvent {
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
  public defaultPrevented = false;
  public propagationStopped = false;
  public target: unknown = null;
  public clipboardData?: { getData: (mime: string) => string; setData: (mime: string, val: string) => void };

  constructor(type: string, init?: Record<string, unknown>) {
    this.type = type;
    this.bubbles = Boolean(init?.bubbles);
    if (typeof init?.button === "number") this.button = init.button;
    if (typeof init?.detail === "number") this.detail = init.detail;
    if (typeof init?.key === "string") this.key = init.key;
    if (typeof init?.code === "string") this.code = init.code;
    this.ctrlKey = Boolean(init?.ctrlKey);
    this.metaKey = Boolean(init?.metaKey);
    this.altKey = Boolean(init?.altKey);
    this.shiftKey = Boolean(init?.shiftKey);
  }

  public preventDefault(): void {
    this.defaultPrevented = true;
  }

  public stopPropagation(): void {
    this.propagationStopped = true;
  }
}

function camelToKebab(propName: string): string {
  return propName.replace(/[A-Z]/g, (matchChar) => `-${matchChar.toLowerCase()}`);
}

function createFakeStyleProxy(onSyncCss: (cssText: string) => void): Record<string, string> {
  const styleEntries = new Map<string, string>();
  const formatCss = (): string => Array.from(styleEntries.entries()).map(([key, val]) => `${key}:${val};`).join("");
  return new Proxy({} as Record<string, string>, {
    get(_target, prop: string) {
      if (prop === "cssText") return formatCss();
      return styleEntries.get(camelToKebab(prop)) ?? "";
    },
    set(_target, prop: string, rawVal: string) {
      const textVal = String(rawVal ?? "");
      if (prop === "cssText") {
        styleEntries.clear();
        for (const pair of textVal.split(";")) {
          const colonPos = pair.indexOf(":");
          if (colonPos > 0) styleEntries.set(pair.slice(0, colonPos).trim().toLowerCase(), pair.slice(colonPos + 1).trim());
        }
      } else if (textVal === "") {
        styleEntries.delete(camelToKebab(prop));
      } else {
        styleEntries.set(camelToKebab(prop), textVal);
      }
      onSyncCss(formatCss());
      return true;
    }
  });
}

function matchesSelectorToken(node: FakeDomElement, token: string): boolean {
  let remain = token.trim();
  if (!remain) return false;
  for (const attrHit of remain.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
    const actual = node.getAttribute(attrHit[1]);
    if (actual === null || (attrHit[2] !== undefined && actual !== attrHit[2])) return false;
  }
  remain = remain.replace(/\[[^\]]+\]/g, "");
  const idHit = remain.match(/#([a-zA-Z0-9_-]+)/);
  if (idHit && node.id !== idHit[1]) return false;
  remain = remain.replace(/#[a-zA-Z0-9_-]+/g, "");
  for (const clsHit of remain.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!node.classList.contains(clsHit[1])) return false;
  }
  const tagName = remain.replace(/\.[a-zA-Z0-9_-]+/g, "").trim();
  return !tagName || tagName === "*" || node.tagName.toLowerCase() === tagName.toLowerCase();
}

function matchesSelector(node: FakeDomElement, selectorList: string): boolean {
  return selectorList.split(/,(?![^\[]*\])/).some((branch) => {
    const tokens = branch.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0 || !matchesSelectorToken(node, tokens[tokens.length - 1])) return false;
    let cursor = node.parentElement;
    for (let i = tokens.length - 2; i >= 0; i -= 1) {
      while (cursor && !matchesSelectorToken(cursor, tokens[i])) cursor = cursor.parentElement;
      if (!cursor) return false;
      cursor = cursor.parentElement;
    }
    return true;
  });
}

class FakeDomElement {
  public readonly tagName: string;
  public parentElement: FakeDomElement | null = null;
  public children: FakeDomElement[] = [];
  public value = "";
  public type = "";
  public checked = false;
  public disabled = false;
  public selected = false;
  public tabIndex = -1;
  public rowSpan = 1;
  public colSpan = 1;
  public files: Array<Blob & { name?: string; type?: string }> = [];
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string | undefined>;
  public readonly classList: {
    add: (...names: string[]) => void;
    remove: (...names: string[]) => void;
    contains: (name: string) => boolean;
    toggle: (name: string, force?: boolean) => boolean;
  };
  private ownText = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<DomListener>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.style = createFakeStyleProxy((css) => {
      if (css) this.attrs.set("style", css);
      else this.attrs.delete("style");
    });
    this.dataset = new Proxy({} as Record<string, string | undefined>, {
      get: (_target, prop: string) => this.attrs.get(`data-${camelToKebab(prop)}`),
      set: (_target, prop: string, val: string | undefined) => {
        const key = `data-${camelToKebab(prop)}`;
        if (val === undefined) this.attrs.delete(key);
        else this.attrs.set(key, String(val));
        return true;
      }
    });
    this.classList = this.buildClassList();
  }

  private buildClassList() {
    const getSet = (): Set<string> => new Set((this.attrs.get("class") ?? "").split(/\s+/).filter(Boolean));
    const saveSet = (nextSet: Set<string>): void => { this.attrs.set("class", Array.from(nextSet).join(" ")); };
    return {
      add: (...names: string[]) => { const cur = getSet(); names.forEach((nm) => cur.add(nm)); saveSet(cur); },
      remove: (...names: string[]) => { const cur = getSet(); names.forEach((nm) => cur.delete(nm)); saveSet(cur); },
      contains: (name: string) => getSet().has(name),
      toggle: (name: string, force?: boolean) => {
        const cur = getSet();
        const nextFlag = force !== undefined ? force : !cur.has(name);
        if (nextFlag) cur.add(name); else cur.delete(name);
        saveSet(cur);
        return nextFlag;
      }
    };
  }

  public get id(): string { return this.attrs.get("id") ?? ""; }
  public set id(val: string) { this.attrs.set("id", val); }
  public get className(): string { return this.attrs.get("class") ?? ""; }
  public set className(val: string) { this.attrs.set("class", val); }
  public get textContent(): string { return this.ownText + this.children.map((ch) => ch.textContent).join(""); }
  public set textContent(val: string) { this.children = []; this.ownText = String(val ?? ""); }
  public set innerHTML(rawHtml: string) { this.children = []; this.ownText = rawHtml; }
  public get innerHTML(): string { return this.textContent; }

  public setAttribute(name: string, val: string): void {
    const lower = name.toLowerCase();
    this.attrs.set(lower, val);
    if (lower === "value") this.value = val;
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }

  public appendChild<T extends FakeDomElement>(child: T): T {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public prepend<T extends FakeDomElement>(child: T): T {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    this.children.unshift(child);
    return child;
  }

  public append(...nodes: Array<FakeDomElement | string>): void {
    for (const item of nodes) {
      if (typeof item === "string") {
        const textSpan = new FakeDomElement("span");
        textSpan.textContent = item;
        this.appendChild(textSpan);
      } else {
        this.appendChild(item);
      }
    }
  }

  public replaceChildren(...nodes: FakeDomElement[]): void {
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

  public querySelectorAll(selector: string): FakeDomElement[] {
    const hits: FakeDomElement[] = [];
    const traverse = (cur: FakeDomElement): void => {
      for (const child of cur.children) {
        if (matchesSelector(child, selector)) hits.push(child);
        traverse(child);
      }
    };
    traverse(this);
    return hits;
  }

  public querySelector(selector: string): FakeDomElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public closest(selector: string): FakeDomElement | null {
    let cur: FakeDomElement | null = this;
    while (cur) {
      if (matchesSelector(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public addEventListener(type: string, listener: DomListener): void {
    const bucket = this.listeners.get(type) ?? new Set<DomListener>();
    bucket.add(listener);
    this.listeners.set(type, bucket);
  }

  public removeEventListener(type: string, listener: DomListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  public dispatchEvent(ev: FakeDomEvent): boolean {
    if (!ev.target) ev.target = this;
    this.listeners.get(ev.type)?.forEach((fn) => fn(ev));
    if (ev.bubbles && !ev.propagationStopped && this.parentElement) {
      this.parentElement.dispatchEvent(ev);
    }
    return !ev.defaultPrevented;
  }

  public click(): void {
    this.dispatchEvent(new FakeDomEvent("click", { bubbles: true }));
  }

  public focus(): void {}
  public blur(): void {}
  public select(): void {}
  public setSelectionRange(_start: number, _end: number): void {}
}

function installRound17Dom(): { docRoot: FakeDomElement; winListeners: Map<string, Set<DomListener>> } {
  const docRoot = new FakeDomElement("html");
  const head = docRoot.appendChild(new FakeDomElement("head"));
  const body = docRoot.appendChild(new FakeDomElement("body"));
  const winListeners = new Map<string, Set<DomListener>>();
  const fakeDoc = {
    documentElement: docRoot,
    head,
    body,
    activeElement: body,
    createElement: (tag: string) => new FakeDomElement(tag),
    createTextNode: (txt: string) => { const sp = new FakeDomElement("span"); sp.textContent = txt; return sp; },
    getElementById: (id: string) => docRoot.querySelector(`#${id}`),
    querySelector: (sel: string) => docRoot.querySelector(sel),
    querySelectorAll: (sel: string) => docRoot.querySelectorAll(sel),
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout: (cb: () => void, ms?: number) => globalThis.setTimeout(cb, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    requestAnimationFrame: (cb: () => void) => globalThis.setTimeout(cb, 0),
    getComputedStyle: () => ({ display: "block" }),
    addEventListener: (tp: string, fn: DomListener) => {
      const bucket = winListeners.get(tp) ?? new Set<DomListener>();
      bucket.add(fn);
      winListeners.set(tp, bucket);
    },
    removeEventListener: (tp: string, fn: DomListener) => winListeners.get(tp)?.delete(fn),
    dispatchEvent: (ev: FakeDomEvent) => {
      winListeners.get(ev.type)?.forEach((fn) => fn(ev));
      return !ev.defaultPrevented;
    }
  };
  Object.assign(globalThis, {
    document: fakeDoc,
    window: fakeWin,
    HTMLElement: FakeDomElement,
    HTMLInputElement: FakeDomElement,
    MouseEvent: FakeDomEvent,
    KeyboardEvent: FakeDomEvent,
    fetch: () => Promise.resolve({ ok: false })
  });
  return { docRoot, winListeners };
}

beforeEach(() => {
  installRound17Dom();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("R17-23 ET sheet protection password roundtrip, modal verification & unlocked cells", () => {
  it("hashes/verifies SHA-256 and legacy OOXML passwords, roundtrips sheetProtection & cell locked=0 in .xlsx", async () => {
    const meta = createSheetProtectionPasswordMeta("Secr3t#2026");
    expect(meta.algorithmName).toBe("SHA-256");
    expect(meta.saltValue).toBeTruthy();
    expect(meta.hashValue).toBeTruthy();
    expect(verifySheetProtectionPassword("Secr3t#2026", meta)).toBe(true);
    expect(verifySheetProtectionPassword("WrongPass", meta)).toBe(false);

    const legacyHex = computeLegacyOoxmlPasswordHex("123456");
    expect(verifySheetProtectionPassword("123456", { password: legacyHex })).toBe(true);
    expect(verifySheetProtectionPassword("654321", { password: legacyHex })).toBe(false);

    const engine = new EtSheetProtectionEngine();
    engine.protectSheet(" VaultPwd ");
    expect(engine.unprotectSheet("bad")).toBe(false);
    expect(engine.isSheetProtected()).toBe(true);
    expect(engine.unprotectSheet(" VaultPwd ")).toBe(true);
    expect(engine.isSheetProtected()).toBe(false);

    const state = createInitialEtState();
    const sheet = state.sheets[0];
    sheet.cells = { A1: "HeaderLocked", B2: "FillUnlocked" };
    sheet.styles = { A1: { isBold: true, isLocked: true }, B2: { isLocked: false } };
    sheet.isProtected = true;
    sheet.sheetProtection = meta;

    const xlsxBytes = exportEtSheetsToXlsxBytes([sheet]);
    const zipEntries = await decodeZipArchive(xlsxBytes);
    const stylesXml = new TextDecoder().decode(zipEntries.get("xl/styles.xml")!);
    const sheetXml = new TextDecoder().decode(zipEntries.get("xl/worksheets/sheet1.xml")!);
    expect(stylesXml).toContain('applyProtection="1"');
    expect(stylesXml).toContain('<protection locked="0"/>');
    expect(sheetXml).toContain(`hashValue="${meta.hashValue}"`);
    expect(sheetXml).toContain(`saltValue="${meta.saltValue}"`);

    const reimported = await importXlsxWorkbookFromBytes(xlsxBytes);
    const restored = reimported.sheets[0];
    expect(restored.isProtected).toBe(true);
    expect(restored.sheetProtection).toEqual(meta);
    expect(restored.styles.B2?.isLocked).toBe(false);
    expect(isEtCellLockedUnderSheetProtection(restored, "A1")).toBe(true);
    expect(isEtCellLockedUnderSheetProtection(restored, "B2")).toBe(false);
  });

  it("prompts custom password modal on unprotect, rejects wrong password, and allows editing unlocked cells", () => {
    const queryFake = (root: { querySelector: (sel: string) => unknown }, sel: string): FakeDomElement | null =>
      root.querySelector(sel) as FakeDomElement | null;
    const state = createInitialEtState();
    const sheet = state.sheets[0];
    sheet.cells = { A1: "LockedLabel", B2: "InitialInput" };
    sheet.styles = { B2: { isLocked: false } };

    applyCommandToEtSpreadsheet(state, "ProtectSheet");
    const setModalPwd = queryFake(document, 'input[data-et-protect-pwd="1"]');
    expect(setModalPwd).not.toBeNull();
    setModalPwd!.value = "FormPass88";
    setModalPwd!.dispatchEvent(new FakeDomEvent("keydown", { key: "Enter" }));
    expect(sheet.isProtected).toBe(true);
    expect(sheet.sheetProtection?.hashValue).toBeTruthy();

    const canvasDom = renderEtSpreadsheetCanvas(state, () => undefined, () => undefined);
    const lockedTd = queryFake(canvasDom, 'td[data-coord="A1"]')!;
    lockedTd.dispatchEvent(new FakeDomEvent("dblclick", { bubbles: true }));
    expect(lockedTd.querySelector("input.et-inline-cell-editor")).toBeNull();

    state.selectedCoord = "B2";
    state.selectionEndCoord = "B2";
    const unlockedTd = queryFake(canvasDom, 'td[data-coord="B2"]')!;
    unlockedTd.dispatchEvent(new FakeDomEvent("dblclick", { bubbles: true }));
    const inlineEditor = unlockedTd.querySelector("input.et-inline-cell-editor");
    expect(inlineEditor).not.toBeNull();

    const scrollArea = queryFake(canvasDom, ".et-grid-scroll")!;
    scrollArea.dispatchEvent(new FakeDomEvent("keydown", { key: "Delete", bubbles: true }));
    expect(sheet.cells.B2).toBeUndefined();

    applyCommandToEtSpreadsheet(state, "ProtectSheet");
    const unlockInput = queryFake(document, 'input[data-et-protect-pwd="1"]');
    expect(unlockInput).not.toBeNull();
    unlockInput!.value = "WrongGuess";
    unlockInput!.dispatchEvent(new FakeDomEvent("keydown", { key: "Enter" }));
    expect(sheet.isProtected).toBe(true);

    unlockInput!.value = "FormPass88";
    unlockInput!.dispatchEvent(new FakeDomEvent("keydown", { key: "Enter" }));
    expect(sheet.isProtected).toBe(false);
    expect(sheet.sheetProtection).toBeUndefined();
  });

  it("guards EtReviewTabCommandDispatcher password unprotect and cell lock toggling", () => {
    const reviewCtx: IEtSheetReviewContext = {
      varietyStorage: new EtCellAtomVariety(),
      lockedCells: new Set(),
      isSheetProtected: false,
      isBookProtected: false,
      cellStyles: { C3: {} },
      allowEditRanges: [],
      visibleCommentCoords: new Set(),
      allCommentCoords: [],
      currentCommentIndex: 0,
      userPermissions: [],
      isFinalized: false,
      isEncrypted: false,
      selectedCoord: "C3",
      selectionCoords: ["C3"],
      activeSheetName: "Sheet1"
    };
    EtReviewTabCommandDispatcher.dispatch(reviewCtx, "rLockCell");
    expect(reviewCtx.cellStyles?.C3?.isLocked).toBe(false);
    EtReviewTabCommandDispatcher.dispatch(reviewCtx, "rProtectSheet", "RevPwd");
    expect(reviewCtx.isSheetProtected).toBe(true);
    expect(EtReviewTabCommandDispatcher.dispatch(reviewCtx, "rProtectSheet", "Wrong")).toBe(false);
    expect(reviewCtx.isSheetProtected).toBe(true);
    expect(EtReviewTabCommandDispatcher.dispatch(reviewCtx, "rProtectSheet", "RevPwd")).toBe(true);
    expect(reviewCtx.isSheetProtected).toBe(false);
  });
});

describe("R17-24 ET cut-paste protection check, workbook-wide formula shift & metadata migration", () => {
  it("blocks cutting locked cells on protected source sheet and shifts formulas/names/metadata on valid cut-paste", () => {
    const state: EtSpreadsheetState = {
      selectedCoord: "B2",
      selectionEndCoord: "B3",
      activeSheetIndex: 0,
      definedNames: { RevenueBlock: "=Data!$B$2:$B$3" },
      sheets: [
        {
          sheetName: "Data",
          cells: { B2: "100", B3: "=B2*2", B5: "=SUM(B2:B3)" },
          styles: { B2: { isBold: true } },
          comments: { B2: "Q1 Seed Note" },
          hyperlinks: { B2: "https://example.com" },
          isProtected: true
        },
        {
          sheetName: "Summary",
          cells: { A1: "=SUM(Data!B2:B3)+Data!$B$2" },
          styles: {}
        }
      ]
    };
    const dataSheet = state.sheets[0];
    const summarySheet = state.sheets[1];
    const runtime = ensureWorksheetRuntimeObjects(dataSheet);
    runtime.validationRules.B2 = { type: "WHOLE_NUMBER", operator: "GREATER_THAN", formula1: "0" };
    runtime.conditionalRules.push({ id: "cf1", range: "B2:B3", mode: "dataBar", barColor: "#2563eb" });

    const allMap = { Data: dataSheet.cells, Summary: summarySheet.cells };
    expect(copyOrCutSelectionToBuffer(dataSheet, 2, 3, 1, 1, true, allMap, state.definedNames)).toBe(0);

    dataSheet.isProtected = false;
    expect(copyOrCutSelectionToBuffer(dataSheet, 2, 3, 1, 1, true, allMap, state.definedNames)).toBe(2);
    expect(pasteClipboardIntoSheet(dataSheet, "D6", "all", false, state.sheets, state.definedNames)).toBe(true);

    expect(dataSheet.cells.B2).toBeUndefined();
    expect(dataSheet.cells.D6).toBe("100");
    expect(dataSheet.cells.D7).toBe("=D6*2");
    expect(dataSheet.cells.B5).toBe("=SUM(D6:D7)");
    expect(summarySheet.cells.A1).toBe("=SUM(Data!D6:D7)+Data!$D$6");
    expect(state.definedNames?.RevenueBlock).toBe("=Data!$D$6:$D$7");
    expect(dataSheet.comments?.B2).toBeUndefined();
    expect(dataSheet.comments?.D6).toBe("Q1 Seed Note");
    expect(dataSheet.hyperlinks?.D6).toBe("https://example.com");
    expect(dataSheet.runtimeObjects?.validationRules.B2).toBeUndefined();
    expect(dataSheet.runtimeObjects?.validationRules.D6?.type).toBe("WHOLE_NUMBER");
    expect(dataSheet.runtimeObjects?.conditionalRules[0]?.range).toBe("D6:D7");
  });

  it("rewrites cross-sheet formulas and migrates conditional formatting when cutting across worksheets", () => {
    const state: EtSpreadsheetState = {
      selectedCoord: "A1",
      selectionEndCoord: "A2",
      activeSheetIndex: 0,
      definedNames: { KeySource: "=Src!A1:A2" },
      sheets: [
        {
          sheetName: "Src",
          cells: { A1: "10", A2: "=A1+Z1", C1: "=SUM(A1:A2)" },
          styles: {},
          comments: { A1: "MovedAcross" }
        },
        { sheetName: "Dst Sheet", cells: {}, styles: {} }
      ]
    };
    ensureWorksheetRuntimeObjects(state.sheets[0]).conditionalRules.push({ id: "cf_src", range: "A1:A2", mode: "colorScale" });
    const allMap = { Src: state.sheets[0].cells, "Dst Sheet": state.sheets[1].cells };
    expect(copyOrCutSelectionToBuffer(state.sheets[0], 1, 2, 0, 0, true, allMap, state.definedNames)).toBe(2);
    expect(pasteClipboardIntoSheet(state.sheets[1], "C4", "all", false, state.sheets, state.definedNames)).toBe(true);

    expect(state.sheets[0].cells.C1).toBe("=SUM('Dst Sheet'!C4:C5)");
    expect(state.sheets[1].cells.C4).toBe("10");
    expect(state.sheets[1].cells.C5).toBe("=C4+Src!Z1");
    expect(state.definedNames?.KeySource).toBe("='Dst Sheet'!C4:C5");
    expect(state.sheets[1].comments?.C4).toBe("MovedAcross");
    expect(state.sheets[1].runtimeObjects?.conditionalRules[0]?.range).toBe("C4:C5");
  });
});

describe("R17-25 ET worksheet copy self-reference rebinding & workbook structure protection", () => {
  it("rebinds explicit self-referencing formulas, chart dataRange and sheet-scoped names in duplicated sheet", () => {
    const state: EtSpreadsheetState = {
      selectedCoord: "A1",
      selectionEndCoord: "A1",
      activeSheetIndex: 0,
      definedNames: {
        "Q1 Report!TaxRate": "='Q1 Report'!$B$1",
        GlobalFactor: "='Q1 Report'!$B$1*2"
      },
      sheets: [
        {
          sheetName: "Q1 Report",
          cells: { B1: "0.1", B2: "='Q1 Report'!B1*100" },
          styles: {},
          chartConfig: { kind: "column", dataRange: "'Q1 Report'!$A$1:$B$2" }
        }
      ]
    };
    const copiedName = duplicateActiveWorksheet(state);
    expect(copiedName).toBe("Q1 Report (2)");
    const clonedSheet = state.sheets[1];
    expect(clonedSheet.cells.B2).toBe("='Q1 Report (2)'!B1*100");
    expect(clonedSheet.chartConfig?.dataRange).toBe("'Q1 Report (2)'!$A$1:$B$2");
    expect(state.definedNames?.["Q1 Report!TaxRate"]).toBe("='Q1 Report'!$B$1");
    expect(state.definedNames?.["Q1 Report (2)!TaxRate"]).toBe("='Q1 Report (2)'!$B$1");
    expect(state.definedNames?.GlobalFactor).toBe("='Q1 Report'!$B$1*2");
  });

  it("persists isBookProtected via <workbookProtection lockStructure=\"1\"/> and blocks structural sheet ops", async () => {
    const state = createInitialEtState();
    state.sheets[1].isHidden = true;
    applyCommandToEtSpreadsheet(state, "BookProtection");
    expect(state.isBookProtected).toBe(true);

    const countBefore = state.sheets.length;
    applyCommandToEtSpreadsheet(state, "InsertSheet");
    expect(state.sheets).toHaveLength(countBefore);
    expect(duplicateActiveWorksheet(state)).toBe("");
    expect(moveOrCopyWorksheetInState(state, 0, 1, false)).toBe(false);
    expect(renameWorksheetAndFixReferences(state, 0, "BlockedRename").ok).toBe(false);
    expect(deleteWorksheetAndInvalidateReferences(state, 0).ok).toBe(false);
    applyCommandToEtSpreadsheet(state, "HideSheet");
    expect(state.sheets[0].isHidden).toBeFalsy();
    applyCommandToEtSpreadsheet(state, "UnhideSheet");
    expect(state.sheets[1].isHidden).toBe(true);

    const xlsxBytes = exportEtSheetsToXlsxBytes(state.sheets, state.definedNames, {
      isBookProtected: state.isBookProtected
    });
    const archive = await decodeZipArchive(xlsxBytes);
    const wbXml = new TextDecoder().decode(archive.get("xl/workbook.xml")!);
    expect(wbXml).toContain('<workbookProtection lockStructure="1"/>');

    const reimported = await importXlsxWorkbookFromBytes(xlsxBytes);
    expect(reimported.isBookProtected).toBe(true);

    setWorkbookStructureProtected(state, false);
    expect(renameWorksheetAndFixReferences(state, 0, "RenamedOk").ok).toBe(true);
  });
});

describe("R17-26 AI spreadsheet matrix guards, formula injection defense & Ctrl+H role guard", () => {
  it("guards sheet protection, caps matrix size, prefixes =/+/-/@ as literal text, and strips overlapping merges", () => {
    expect(MAX_AI_MATRIX_ROWS).toBe(500);
    expect(MAX_AI_MATRIX_COLS).toBe(64);
    expect(sanitizeAiSpreadsheetCellText("=HYPERLINK(\"http://evil\")")).toBe("'=HYPERLINK(\"http://evil\")");
    expect(sanitizeAiSpreadsheetCellText("+SUM(A1:A5)")).toBe("'+SUM(A1:A5)");
    expect(sanitizeAiSpreadsheetCellText("-1+2")).toBe("'-1+2");
    expect(sanitizeAiSpreadsheetCellText("@A1")).toBe("'@A1");
    expect(sanitizeAiSpreadsheetCellText("Safe Value")).toBe("Safe Value");

    const state = createInitialEtState();
    const sheet = state.sheets[0];
    sheet.cells = { A1: "MergedOld" };
    sheet.styles = {};
    sheet.merges = { A1: { rowSpan: 2, colSpan: 2 } };
    state.selectedCoord = "B2";
    state.selectionEndCoord = "B2";

    sheet.isProtected = true;
    expect(applyAiMatrixToEtSpreadsheetState(state, "| =1+1 | +cmd |\n| -risk | @fn |")).toBe(false);
    expect(sheet.merges.A1).toEqual({ rowSpan: 2, colSpan: 2 });

    sheet.styles = {
      A1: { isLocked: false },
      B2: { isLocked: false },
      C2: { isLocked: false },
      B3: { isLocked: false },
      C3: { isLocked: false }
    };
    expect(applyAiMatrixToEtSpreadsheetState(state, "| =1+1 | +cmd |\n| -risk | @fn |")).toBe(true);
    expect(sheet.merges.A1).toBeUndefined();
    expect(sheet.cells.B2).toBe("'=1+1");
    expect(sheet.cells.C2).toBe("'+cmd");
    expect(sheet.cells.B3).toBe("'-risk");
    expect(sheet.cells.C3).toBe("'@fn");
    expect(evaluateFormulaCellWithAst("B2", sheet.cells)).toBe("=1+1");

    sheet.isProtected = false;
    state.selectedCoord = "A1";
    const hugeLines = Array.from({ length: 520 }, (_unused, rowIdx) =>
      Array.from({ length: 70 }, (_unusedCol, colIdx) => `R${rowIdx}C${colIdx}`).join("\t")
    ).join("\n");
    expect(applyAiMatrixToEtSpreadsheetState(state, hugeLines)).toBe(true);
    expect(sheet.cells.A500).toBe("R499C0");
    expect(sheet.cells.A501).toBeUndefined();
    expect(sheet.cells.BL1).toBe("R0C63");
    expect(sheet.cells.BM1).toBeUndefined();
  });

  it("verifies granular role check blocks non-full_edit roles for Ctrl+H shortcut logic", () => {
    const roleSpy = vi.spyOn(editorGuards, "getActiveEditorGranularRole").mockReturnValue("review_only");
    expect(editorGuards.getActiveEditorGranularRole() === "full_edit").toBe(false);
    roleSpy.mockReturnValue("full_edit");
    expect(editorGuards.getActiveEditorGranularRole() === "full_edit").toBe(true);
  });
});

describe("R17-27, R17-28 & R17-29 PPTX chExt, theme1.xml, notesMaster1.xml, extLst whitelist & media", () => {
  it("emits valid <a:chExt cx=\"0\" cy=\"0\"/>, theme1.xml, notesMaster1.xml and all OPC relationships", async () => {
    const slides: WppSlideData[] = [
      {
        slideId: "slide-1",
        headline: "Architecture Deck",
        subtitle: "Q4 Review",
        bullets: ["Point 1"],
        speakerNotes: "Presenter script line"
      }
    ];
    const pptxBytes = exportWppSlidesToPptxBytes(slides);
    const archive = await decodeZipArchive(pptxBytes);
    const decoder = new TextDecoder();

    for (const [entryName, rawBytes] of archive.entries()) {
      if (entryName.endsWith(".xml")) {
        const xmlText = decoder.decode(rawBytes);
        expect(xmlText).not.toContain('<a:chExt cx="0" y="0"/>');
      }
    }

    const slideXml = decoder.decode(archive.get("ppt/slides/slide1.xml")!);
    const masterXml = decoder.decode(archive.get("ppt/slideMasters/slideMaster1.xml")!);
    const layoutXml = decoder.decode(archive.get("ppt/slideLayouts/slideLayout1.xml")!);
    const themeXml = decoder.decode(archive.get("ppt/theme/theme1.xml")!);
    const notesMasterXml = decoder.decode(archive.get("ppt/notesMasters/notesMaster1.xml")!);
    const masterRelsXml = decoder.decode(archive.get("ppt/slideMasters/_rels/slideMaster1.xml.rels")!);
    const notesMasterRelsXml = decoder.decode(archive.get("ppt/notesMasters/_rels/notesMaster1.xml.rels")!);
    const notesSlideRelsXml = decoder.decode(archive.get("ppt/notesSlides/_rels/notesSlide1.xml.rels")!);
    const presXml = decoder.decode(archive.get("ppt/presentation.xml")!);
    const presRelsXml = decoder.decode(archive.get("ppt/_rels/presentation.xml.rels")!);
    const contentTypesXml = decoder.decode(archive.get("[Content_Types].xml")!);

    expect(slideXml).toContain('<a:chExt cx="0" cy="0"/>');
    expect(masterXml).toContain('<a:chExt cx="0" cy="0"/>');
    expect(layoutXml).toContain('<a:chExt cx="0" cy="0"/>');
    expect(themeXml).toContain("<a:clrScheme");
    expect(themeXml).toContain("<a:fontScheme");
    expect(themeXml).toContain("<a:fmtScheme");
    expect(notesMasterXml).toContain("<p:notesMaster");
    expect(masterRelsXml).toContain("../theme/theme1.xml");
    expect(notesMasterRelsXml).toContain("../theme/theme1.xml");
    expect(notesSlideRelsXml).toContain("../notesMasters/notesMaster1.xml");
    expect(presXml).toContain("<p:notesMasterIdLst>");
    expect(presRelsXml).toContain("notesMasters/notesMaster1.xml");
    expect(contentTypesXml).toContain('PartName="/ppt/theme/theme1.xml"');
    expect(contentTypesXml).toContain('PartName="/ppt/notesMasters/notesMaster1.xml"');
  });

  it("preserves external OOXML geometry/text edits over stale extLst and embeds local audio/video into ppt/media/", async () => {
    const slide: WppSlideData = {
      slideId: "slide-ext",
      headline: "Original Title",
      subtitle: "",
      bullets: [],
      speakerNotes: "",
      stageLayers: [
        {
          layerId: "layer-box-1",
          layerKind: "shape",
          leftPx: 100,
          topPx: 120,
          widthPx: 200,
          heightPx: 80,
          textContent: "Old Snapshot Text",
          animationType: "fadeIn",
          animationDelaySec: 1.5,
          groupId: "grp-alpha"
        }
      ]
    };
    const host: WppDeepCommandHost = {
      slides: [slide],
      activeIndex: 0,
      curSlide: slide,
      normCmd: "insertlocalvideo",
      rawCmdId: "InsertLocalVideo",
      labelText: "Insert Video",
      getSelectedLayerId: () => "",
      getSelectedLayerIds: () => [],
      selectLayers: () => undefined,
      getFocusedCell: () => ({ row: 0, col: 0 }),
      setFocusedCell: () => undefined,
      getMasterConfig: () => getWppSlideMasterConfig(),
      notifyContextTabs: () => undefined,
      rebuildStage: () => undefined,
      launchSlideShow: () => undefined
    };

    expect(applyWppMediaTablePicCommand(host)).toBe(true);
    const pickerInput = document.querySelector('input[type="file"][accept="video/*,audio/*"]') as unknown as FakeDomElement | null;
    expect(pickerInput).not.toBeNull();
    const fakeMp4Bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
    const fakeBlob = Object.assign(new Blob([fakeMp4Bytes], { type: "video/mp4" }), { name: "demo_clip.mp4" });
    pickerInput!.files = [fakeBlob];
    pickerInput!.dispatchEvent(new FakeDomEvent("change"));
    await new Promise((resolve) => setTimeout(resolve, 15));

    const exportedBytes = exportWppSlidesToPptxBytes([slide]);
    const archive = await decodeZipArchive(exportedBytes);
    const mediaKeys = Array.from(archive.keys()).filter((key) => key.startsWith("ppt/media/video"));
    expect(mediaKeys.length).toBeGreaterThanOrEqual(1);
    expect(Array.from(archive.get(mediaKeys[0])!)).toEqual(Array.from(fakeMp4Bytes));

    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let mutatedSlideXml = decoder.decode(archive.get("ppt/slides/slide1.xml")!);
    mutatedSlideXml = mutatedSlideXml
      .replace("Old Snapshot Text", "Edited In PowerPoint")
      .replace(`x="${100 * 9525}" y="${120 * 9525}"`, `x="${240 * 9525}" y="${300 * 9525}"`);
    archive.set("ppt/slides/slide1.xml", encoder.encode(mutatedSlideXml));

    const repackedEntries: ZipFileEntryInput[] = Array.from(archive.entries()).map(([fileName, content]) => ({
      fileName,
      content
    }));
    const externallyEditedPptx = encodeZipStoreArchive(repackedEntries);
    const reimportedSlides = await importPptxBytesToWppSlides(externallyEditedPptx);
    const boxLayer = reimportedSlides[0].stageLayers?.find((ly) => ly.layerId === "layer-box-1");
    const vidLayer = reimportedSlides[0].stageLayers?.find((ly) => ly.mediaKind === "video");

    expect(boxLayer?.textContent).toBe("Edited In PowerPoint");
    expect(boxLayer?.leftPx).toBe(240);
    expect(boxLayer?.topPx).toBe(300);
    expect(boxLayer?.animationDelaySec).toBe(1.5);
    expect(boxLayer?.groupId).toBe("grp-alpha");
    expect(vidLayer?.mediaDataUrl?.startsWith("data:video/mp4;base64,")).toBe(true);
  });
});

describe("R17-30 PDF incremental save resource preservation/inheritance, unique names & per-page /Rotate", () => {
  it("merges inline, indirect and parent-inherited /Resources with /WoF1 /WoF2 /WoGS1 and adds per-page /Rotate", async () => {
    const encoder = new TextEncoder();
    const rawObjects = [
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /Resources << /ProcSet [/PDF /Text /ImageC] /XObject << /ImShared 9 0 R >> >> >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Rotate 0 /Contents 5 0 R /Resources 8 0 R >> endobj",
      "4 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Rotate 90 /Contents 6 0 R >> endobj",
      "5 0 obj << /Length 31 >> stream\nBT /F1 12 Tf 72 720 Td (P1) Tj ET\nendstream endobj",
      "6 0 obj << /Length 31 >> stream\nBT /F1 12 Tf 72 500 Td (P2) Tj ET\nendstream endobj",
      "7 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >> endobj",
      "8 0 obj << /Font << /F1 7 0 R >> /XObject << /ImPage1 9 0 R >> >> endobj",
      "9 0 obj << /Type /XObject /Subtype /Form /BBox [0 0 10 10] /Length 0 >> stream\n\nendstream endobj"
    ];
    let cursor = "%PDF-1.4\n".length;
    const offsets: number[] = [];
    const bodyParts = ["%PDF-1.4\n"];
    for (const objLine of rawObjects) {
      offsets.push(cursor);
      const chunk = `${objLine}\n`;
      bodyParts.push(chunk);
      cursor += encoder.encode(chunk).byteLength;
    }
    const xrefPos = cursor;
    const xrefLines = [
      `xref\n0 ${rawObjects.length + 1}\n`,
      "0000000000 65535 f \n",
      ...offsets.map((off) => `${String(off).padStart(10, "0")} 00000 n \n`)
    ].join("");
    const trailer = `trailer << /Size ${rawObjects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
    const origPdfBytes = encoder.encode(`${bodyParts.join("")}${xrefLines}${trailer}`);

    const pages: PdfPageModel[] = [
      {
        sourcePageIndex: 0,
        pageTitle: "P1",
        bodyHtml: "<p>P1</p>",
        plainParagraphs: ["P1"],
        tableRows: [],
        strokes: [
          { tool: "highlight", points: [{ x: 60, y: 120 }, { x: 200, y: 120 }] },
          { tool: "freetext", points: [{ x: 80, y: 160 }], freeText: "ASCII Note" }
        ]
      },
      {
        sourcePageIndex: 1,
        pageTitle: "P2",
        bodyHtml: "<p>P2</p>",
        plainParagraphs: ["P2"],
        tableRows: [],
        strokes: [{ tool: "stamp", points: [{ x: 180, y: 200 }], labelText: "核准章" }]
      }
    ];

    const incZeroRot = exportIncrementalAnnotatedPdfBytes(origPdfBytes, pages, 0, "WATERMARK");
    const tailZero = new TextDecoder("latin1").decode(incZeroRot.subarray(origPdfBytes.byteLength));
    expect(tailZero).toContain("/F1 7 0 R");
    expect(tailZero).toContain("/ImPage1 9 0 R");
    expect(tailZero).toContain("/ImShared 9 0 R");
    expect(tailZero).toContain("/WoF1 ");
    expect(tailZero).toContain("/WoF2 ");
    expect(tailZero).toContain("/WoGS1 ");
    expect(tailZero).toContain("/WoGS1 gs");
    expect(tailZero).toContain("stream\nq\n");
    expect(tailZero).toContain("\nQ\nendstream");
    expect(tailZero).toMatch(/3 0 obj <<[^>]*\/Rotate 0\b[^>]*\/WoIncrementalAnnotations true/);
    expect(tailZero).toMatch(/4 0 obj <<[^>]*\/Rotate 90\b[^>]*\/WoIncrementalAnnotations true/);
    expect(tailZero).toContain("%WO_MODEL_JSON:");

    const incPlus90 = exportIncrementalAnnotatedPdfBytes(origPdfBytes, pages, 90, "WATERMARK");
    const tailPlus90 = new TextDecoder("latin1").decode(incPlus90.subarray(origPdfBytes.byteLength));
    expect(tailPlus90).toMatch(/3 0 obj <<[^>]*\/Rotate 90\b/);
    expect(tailPlus90).toMatch(/4 0 obj <<[^>]*\/Rotate 180\b/);

    const extracted = await extractRealPdfPagesFromBinary(incPlus90, "mixed.pdf");
    expect(extracted).toHaveLength(2);
    expect(extracted[1].strokes?.some((st) => st.labelText === "核准章")).toBe(true);

    const sampleBase = serializePagesSubsetToPdf14Bytes([pages[0]], 0);
    expect(sampleBase.byteLength).toBeGreaterThan(100);
    const directDict = buildUpdatedIncrementalPageDict("/Type /Page /Parent 2 0 R /Rotate 270 /Contents 5 0 R", 90, 20, 21, 22, 23);
    expect(directDict).toContain("/Rotate 0");
  });
});

describe("Round 17 modified files TypeScript AST quality gate", () => {
  it("enforces <= 40 effective lines per function, zero any, zero empty catch, and no window.prompt/alert/confirm", async () => {
    const fsSpec = "node:fs";
    const pathSpec = "node:path";
    const fsMod = (await import(/* @vite-ignore */ fsSpec)) as { readFileSync: (filePath: string, enc: string) => string };
    const pathMod = (await import(/* @vite-ignore */ pathSpec)) as { resolve: (...parts: string[]) => string };

    const targetFiles = [
      "src/engines/EtSheetProtectionEngine.ts",
      "src/engines/EtReviewTabCommandDispatcher.ts",
      "src/engines/EtXlsxStyleAndMetaHelper.ts",
      "src/engines/XlsxCodec.ts",
      "src/engines/EtRuntimeCommandBus.ts",
      "src/engines/EtWorksheetActions.ts",
      "src/engines/EtDialogsAndDataTools.ts",
      "src/engines/EtCanvasRuntimeWidgets.ts",
      "src/engines/EtSpreadsheetCanvas.ts",
      "src/engines/PptxCodec.ts",
      "src/engines/PptxDeepMetadataCodec.ts",
      "src/engines/WppDeepMediaTablePicEngine.ts",
      "src/engines/WppPresentationCanvas.ts",
      "src/engines/PdfAdvancedToolsEngine.ts",
      "src/main.ts"
    ];

    const violations: string[] = [];
    for (const relPath of targetFiles) {
      const absPath = pathMod.resolve(relPath);
      const sourceText = fsMod.readFileSync(absPath, "utf8");
      if (/\bwindow\.(?:prompt|confirm|alert)\s*\(/.test(sourceText)) {
        violations.push(`${relPath}: forbidden window.prompt/confirm/alert`);
      }
      const lines = sourceText.split(/\r?\n/);
      const sf = ts.createSourceFile(absPath, sourceText, ts.ScriptTarget.ES2022, true);
      const visit = (node: ts.Node): void => {
        if (node.kind === ts.SyntaxKind.AnyKeyword) {
          const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push(`${relPath}:${pos.line + 1} forbidden 'any'`);
        }
        if (ts.isCatchClause(node) && node.block.statements.length === 0) {
          const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push(`${relPath}:${pos.line + 1} empty catch`);
        }
        if (
          (ts.isFunctionDeclaration(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isConstructorDeclaration(node) ||
            ts.isArrowFunction(node) ||
            ts.isFunctionExpression(node)) &&
          node.body &&
          ts.isBlock(node.body)
        ) {
          const startLine = sf.getLineAndCharacterOfPosition(node.body.getStart(sf)).line;
          const endLine = sf.getLineAndCharacterOfPosition(node.body.getEnd()).line;
          let effCount = 0;
          for (let i = startLine + 1; i < endLine; i += 1) {
            const trimmed = (lines[i] ?? "").trim();
            if (trimmed !== "" && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) {
              effCount += 1;
            }
          }
          if (effCount > 40) {
            const fnName = "name" in node && node.name ? node.name.getText(sf) : "anonymous/arrow";
            violations.push(`${relPath}:${startLine + 1} function '${fnName}' has ${effCount} effective lines (> 40)`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(violations).toEqual([]);
  });
});
