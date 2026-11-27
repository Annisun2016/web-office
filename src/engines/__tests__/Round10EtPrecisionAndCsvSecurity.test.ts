import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../WppPresentationCanvas", () => ({}));

import {
  buildFormSubmissionsUtf8CsvContent,
  buildFormSummaryXlsxBytes,
  createBaseModalShell,
  escapeRfc4180Cell,
  sanitizeFormulaInjectionCell,
  type FormSubmissionRowDto
} from "../../docspace/editorDialogsAndForms";
import { applyInterchangeGridToSheet, convertPlainClipboardTextToGrid } from "../EtClipboardRichInterop";
import { attachFormulaAutoCompleteSession, closeEtFormulaPopupsAndSession } from "../EtFormulaAutoCompleteAndTip";
import {
  evaluateFormulaCellWithAst,
  formatEtCellDisplayByNumFmt,
  isSafeLosslessNumericLiteral
} from "../EtFormulaEvaluator";
import {
  computeWorksheetSummaryText,
  createInitialEtState,
  decodeCsvBytesToEtSheet,
  encodeEtSheetToCsvBytes,
  evaluateCellDisplayValue,
  flushActiveEtCellEditSync,
  renderEtSpreadsheetCanvas,
  serializeEtSheetToRfc4180Csv,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";
import { exportEtSheetsToXlsxBytes, importXlsxBytesToEtSheets } from "../XlsxCodec";
import { decodeZipArchive } from "../ZipArchiveCodec";

interface DomEventLike {
  type: string;
  key?: string;
  code?: string;
  keyCode?: number;
  isComposing?: boolean;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  bubbles?: boolean;
  cancelable?: boolean;
  target?: unknown;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function createDomEvent(type: string, init: Partial<DomEventLike> = {}): DomEventLike {
  const ev: DomEventLike = {
    type,
    bubbles: true,
    cancelable: true,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault: () => { ev.defaultPrevented = true; },
    stopPropagation: () => { ev.propagationStopped = true; },
    ...init
  };
  return ev;
}

class HarnessClassList {
  constructor(private readonly owner: HarnessElement) {}

  private listTokens(): string[] {
    return this.owner.className.split(/\s+/).filter(Boolean);
  }

  add(...tokens: string[]): void {
    const merged = new Set(this.listTokens());
    for (const token of tokens) if (token) merged.add(token);
    this.owner.className = [...merged].join(" ");
  }

  remove(...tokens: string[]): void {
    const blocked = new Set(tokens);
    this.owner.className = this.listTokens().filter((tok) => !blocked.has(tok)).join(" ");
  }

  contains(token: string): boolean {
    return this.listTokens().includes(token);
  }

  toggle(token: string, force?: boolean): boolean {
    const shouldHave = force ?? !this.contains(token);
    if (shouldHave) this.add(token);
    else this.remove(token);
    return shouldHave;
  }
}

function readHarnessAttr(el: HarnessElement, attrName: string): string | null {
  const direct = el.getAttribute(attrName);
  if (direct !== null) return direct;
  if (attrName.startsWith("data-")) {
    const camel = attrName.slice(5).replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
    if (camel in el.dataset) return el.dataset[camel] ?? null;
  }
  return null;
}

function matchesSimpleSelector(el: HarnessElement, selectorPart: string): boolean {
  let rest = selectorPart.trim().replace(/:not\([^)]+\)/g, "");
  const attrPattern = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let attrMatch = attrPattern.exec(rest);
  while (attrMatch) {
    const attrVal = readHarnessAttr(el, attrMatch[1]!.trim());
    if (attrVal === null) return false;
    if (attrMatch[2] !== undefined && attrVal !== attrMatch[2]) return false;
    attrMatch = attrPattern.exec(rest);
  }
  rest = rest.replace(attrPattern, "");
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && el.id !== idMatch[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const clsMatch of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!el.classList.contains(clsMatch[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rest || rest === "*" || el.tagName.toLowerCase() === rest.toLowerCase();
}

function matchesSelectorChain(el: HarnessElement, fullSelector: string): boolean {
  if (fullSelector.includes(",")) {
    return fullSelector.split(",").some((branch) => matchesSelectorChain(el, branch));
  }
  const chain = fullSelector.trim().split(/\s+/).filter(Boolean);
  if (chain.length === 0) return false;
  if (!matchesSimpleSelector(el, chain[chain.length - 1]!)) return false;
  let ancestor = el.parentNode;
  for (let idx = chain.length - 2; idx >= 0; idx -= 1) {
    while (ancestor && !matchesSimpleSelector(ancestor, chain[idx]!)) ancestor = ancestor.parentNode;
    if (!ancestor) return false;
    ancestor = ancestor.parentNode;
  }
  return true;
}

class HarnessElement {
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  placeholder = "";
  title = "";
  hidden = false;
  disabled = false;
  tabIndex = 0;
  selectionStart: number | null = 0;
  selectionEnd: number | null = 0;
  private ownText = "";
  readonly style: Record<string, string> & { cssText: string } = { cssText: "" };
  readonly dataset: Record<string, string> = {};
  readonly classList = new HarnessClassList(this);
  parentNode: HarnessElement | null = null;
  readonly children: HarnessElement[] = [];
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(ev: DomEventLike) => void>>();

  constructor(tag: string, private readonly ownerDoc: HarnessDocument) {
    this.tagName = tag.toUpperCase();
  }

  get isConnected(): boolean {
    let cur: HarnessElement | null = this;
    while (cur) {
      if (cur === this.ownerDoc.body) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get textContent(): string {
    if (this.children.length === 0) return this.ownText;
    return this.ownText + this.children.map((ch) => ch.textContent).join("");
  }

  set textContent(nextText: string) {
    this.children.splice(0, this.children.length);
    this.ownText = String(nextText);
  }

  set innerHTML(rawHtml: string) {
    if (rawHtml === "") {
      this.children.splice(0, this.children.length);
      this.ownText = "";
    }
  }

  get innerHTML(): string {
    return this.textContent;
  }

  setAttribute(attrName: string, attrVal: string): void {
    const strVal = String(attrVal);
    this.attrs.set(attrName, strVal);
    if (attrName === "id") this.id = strVal;
    if (attrName === "class") this.className = strVal;
    if (attrName.startsWith("data-")) {
      const camel = attrName.slice(5).replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
      this.dataset[camel] = strVal;
    }
  }

  getAttribute(attrName: string): string | null {
    if (attrName === "id" && this.id) return this.id;
    return this.attrs.get(attrName) ?? null;
  }

  removeAttribute(attrName: string): void {
    this.attrs.delete(attrName);
  }

  contains(other: HarnessElement | null): boolean {
    let cursor: HarnessElement | null = other;
    while (cursor) {
      if (cursor === this) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  appendChild<TNode extends HarnessElement>(child: TNode): TNode {
    if (!(child instanceof HarnessElement)) return child;
    child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: Array<HarnessElement | string>): void {
    for (const item of nodes) {
      if (item instanceof HarnessElement) this.appendChild(item);
      else this.ownText += String(item);
    }
  }

  replaceChildren(...nodes: HarnessElement[]): void {
    for (const oldChild of [...this.children]) oldChild.remove();
    this.ownText = "";
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parentNode) return;
    const pos = this.parentNode.children.indexOf(this);
    if (pos >= 0) this.parentNode.children.splice(pos, 1);
    this.parentNode = null;
  }

  focus(): void {
    const prev = this.ownerDoc.activeElement;
    this.ownerDoc.activeElement = this;
    if (prev && prev !== this) prev.dispatchEvent(createDomEvent("blur", { bubbles: false, target: prev }));
    this.dispatchEvent(createDomEvent("focus", { bubbles: false, target: this }));
  }

  blur(): void {
    if (this.ownerDoc.activeElement === this) {
      this.ownerDoc.activeElement = this.ownerDoc.body;
    }
    this.dispatchEvent(createDomEvent("blur", { bubbles: false, target: this }));
  }

  select(): void {
    this.selectionStart = 0;
    this.selectionEnd = this.value.length;
  }

  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
  }

  getBoundingClientRect(): { left: number; top: number; bottom: number; right: number; width: number; height: number } {
    return { left: 20, top: 20, bottom: 44, right: 200, width: 180, height: 24 };
  }

  scrollIntoView(): void {}

  addEventListener(evType: string, listener: (ev: DomEventLike) => void): void {
    const bucket = this.listeners.get(evType) ?? new Set<(ev: DomEventLike) => void>();
    bucket.add(listener);
    this.listeners.set(evType, bucket);
  }

  removeEventListener(evType: string, listener: (ev: DomEventLike) => void): void {
    this.listeners.get(evType)?.delete(listener);
  }

  dispatchEvent(ev: DomEventLike): boolean {
    if (!ev.target) ev.target = this;
    for (const listener of [...(this.listeners.get(ev.type) ?? [])]) listener(ev);
    if (ev.bubbles !== false && !ev.propagationStopped) {
      if (this.parentNode) this.parentNode.dispatchEvent(ev);
      else if (this === this.ownerDoc.body) this.ownerDoc.ownerWin?.dispatchEvent(ev);
    }
    return !ev.defaultPrevented;
  }

  querySelector<TRes = HarnessElement>(selector: string): TRes | null {
    return (this.querySelectorAll(selector)[0] as unknown as TRes) ?? null;
  }

  querySelectorAll<TRes = HarnessElement>(selector: string): TRes[] {
    const collected: HarnessElement[] = [];
    const walk = (node: HarnessElement): void => {
      for (const child of node.children) {
        if (matchesSelectorChain(child, selector)) collected.push(child);
        walk(child);
      }
    };
    walk(this);
    return collected as unknown as TRes[];
  }
}

class HarnessDocument {
  readonly body: HarnessElement;
  activeElement: HarnessElement | null;
  ownerWin: HarnessWindow | null = null;

  constructor() {
    this.body = new HarnessElement("body", this);
    this.activeElement = this.body;
  }

  createElement(tag: string): HarnessElement {
    return new HarnessElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): HarnessElement {
    return new HarnessElement(tag, this);
  }

  getElementById(targetId: string): HarnessElement | null {
    return this.body.querySelector(`#${targetId}`);
  }

  querySelector<TRes = HarnessElement>(selector: string): TRes | null {
    return this.body.querySelector<TRes>(selector);
  }

  querySelectorAll<TRes = HarnessElement>(selector: string): TRes[] {
    return this.body.querySelectorAll<TRes>(selector);
  }
}

class HarnessWindow {
  innerWidth = 1280;
  innerHeight = 800;
  private readonly listeners = new Map<string, Set<(ev: DomEventLike) => void>>();

  constructor(readonly document: HarnessDocument) {
    document.ownerWin = this;
  }

  setTimeout = globalThis.setTimeout.bind(globalThis);
  clearTimeout = globalThis.clearTimeout.bind(globalThis);
  requestAnimationFrame(cb: () => void): number {
    return Number(globalThis.setTimeout(cb, 0));
  }

  addEventListener(evType: string, listener: (ev: DomEventLike) => void): void {
    const bucket = this.listeners.get(evType) ?? new Set<(ev: DomEventLike) => void>();
    bucket.add(listener);
    this.listeners.set(evType, bucket);
  }

  removeEventListener(evType: string, listener: (ev: DomEventLike) => void): void {
    this.listeners.get(evType)?.delete(listener);
  }

  dispatchEvent(ev: DomEventLike): boolean {
    for (const listener of [...(this.listeners.get(ev.type) ?? [])]) listener(ev);
    return !ev.defaultPrevented;
  }
}

describe("Round 10 (2B-1): ET 中文 IME 守卫、在编单元格同步结算、长数字无损精度与防公式注入", () => {
  let harnessDoc: HarnessDocument;
  let harnessWin: HarnessWindow;

  beforeEach(() => {
    harnessDoc = new HarnessDocument();
    harnessWin = new HarnessWindow(harnessDoc);
    Object.assign(globalThis, {
      document: harnessDoc,
      window: harnessWin
    });
  });

  afterEach(() => {
    closeEtFormulaPopupsAndSession(true);
    vi.useRealTimers();
  });

  describe("R10-14: 单元格 / 公式栏 / 名称框 / 网格中文 IME isComposing 守卫", () => {
    it("公式/单元格编辑在 IME 组词期不弹出补全浮层抢夺方向键/回车/Esc，选词 compositionend 后刷新提示", async () => {
      const primaryInput = harnessDoc.createElement("input") as unknown as HTMLInputElement;
      const mirrorInput = harnessDoc.createElement("input") as unknown as HTMLInputElement;
      const tableEl = harnessDoc.createElement("table") as unknown as HTMLTableElement;
      harnessDoc.body.append(
        primaryInput as unknown as HarnessElement,
        mirrorInput as unknown as HarnessElement,
        tableEl as unknown as HarnessElement
      );

      const syncedTexts: string[] = [];
      let committedCount = 0;
      let canceledCount = 0;

      attachFormulaAutoCompleteSession({
        primaryInput,
        mirrorInput,
        tableElement: tableEl,
        onSyncText: (text) => syncedTexts.push(text),
        onCommitEdit: () => { committedCount += 1; },
        onCancelEdit: () => { canceledCount += 1; },
        pointedRangeSpan: null
      });
      await Promise.resolve();

      primaryInput.value = "=SU";
      primaryInput.setSelectionRange(3, 3);
      (primaryInput as unknown as HarnessElement).dispatchEvent(createDomEvent("input", { isComposing: true }));

      expect(mirrorInput.value).toBe("=SU");
      expect(syncedTexts.at(-1)).toBe("=SU");
      expect(harnessDoc.getElementById("et-formula-autocomplete-popup")).toBeNull();

      (primaryInput as unknown as HarnessElement).dispatchEvent(createDomEvent("keydown", { key: "Enter", isComposing: true }));
      (primaryInput as unknown as HarnessElement).dispatchEvent(createDomEvent("keydown", { key: "Escape", keyCode: 229 }));
      (primaryInput as unknown as HarnessElement).dispatchEvent(createDomEvent("keydown", { key: "ArrowDown", isComposing: true }));
      expect(committedCount).toBe(0);
      expect(canceledCount).toBe(0);

      (primaryInput as unknown as HarnessElement).dispatchEvent(createDomEvent("compositionend"));
      expect(harnessDoc.getElementById("et-formula-autocomplete-popup")).not.toBeNull();
    });

    it("名称框与网格容器在 isComposing 或 keyCode === 229 时忽略跳转与覆盖输入", () => {
      const state = createInitialEtState();
      const initialCoord = state.selectedCoord;
      let navigateCalls = 0;
      const viewport = renderEtSpreadsheetCanvas(
        state,
        (startCoord, endCoord) => {
          navigateCalls += 1;
          state.selectedCoord = startCoord;
          state.selectionEndCoord = endCoord;
        },
        () => {}
      ) as unknown as HarnessElement;
      harnessDoc.body.appendChild(viewport);

      const nameBox = viewport.querySelector<HarnessElement>(".et-name-box")!;
      nameBox.value = "C5";
      nameBox.dispatchEvent(createDomEvent("keydown", { key: "Enter", isComposing: true }));
      nameBox.dispatchEvent(createDomEvent("keydown", { key: "Enter", keyCode: 229 }));
      expect(navigateCalls).toBe(0);
      expect(state.selectedCoord).toBe(initialCoord);

      const gridScroll = viewport.querySelector<HarnessElement>(".et-grid-scroll")!;
      gridScroll.dispatchEvent(createDomEvent("keydown", { key: "n", isComposing: true }));
      gridScroll.dispatchEvent(createDomEvent("keydown", { key: "Backspace", keyCode: 229 }));
      expect(viewport.querySelector(".et-inline-cell-editor")).toBeNull();
      expect(state.sheets[0]!.cells[initialCoord]).toBeDefined();

      nameBox.dispatchEvent(createDomEvent("keydown", { key: "Enter", isComposing: false }));
      expect(navigateCalls).toBe(1);
      expect(state.selectedCoord).toBe("C5");
    });
  });

  describe("R10-15: 电子表格在编单元格同步结算 flushActiveEtCellEditSync", () => {
    it("立即同步结算活动 .et-inline-cell-editor 并阻止 120ms blur 定时器重复提交", () => {
      vi.useFakeTimers();
      harnessWin.setTimeout = globalThis.setTimeout.bind(globalThis);
      harnessWin.clearTimeout = globalThis.clearTimeout.bind(globalThis);

      const state = createInitialEtState();
      const updatedRecords: Array<{ coord: string; value: string }> = [];
      const viewport = renderEtSpreadsheetCanvas(
        state,
        () => {},
        (coord, value) => updatedRecords.push({ coord, value })
      ) as unknown as HarnessElement;
      harnessDoc.body.appendChild(viewport);

      const cellB2 = viewport.querySelector<HarnessElement>('td[data-coord="B2"]')!;
      cellB2.dispatchEvent(createDomEvent("dblclick"));

      const inlineEditor = viewport.querySelector<HarnessElement>(".et-inline-cell-editor")!;
      expect(inlineEditor).not.toBeNull();
      inlineEditor.value = "98765";
      inlineEditor.dispatchEvent(createDomEvent("input"));
      inlineEditor.blur();

      expect(updatedRecords).toHaveLength(0);
      const didFlush = flushActiveEtCellEditSync();
      expect(didFlush).toBe(true);
      expect(state.sheets[0]!.cells.B2).toBe("98765");
      expect(updatedRecords).toEqual([{ coord: "B2", value: "98765" }]);

      vi.advanceTimersByTime(200);
      expect(updatedRecords).toHaveLength(1);
      expect(flushActiveEtCellEditSync()).toBe(false);
    });

    it("支持通过全局事件 wo:flush-active-cell-edit 同步结算修改态 .et-formula-input", () => {
      const state = createInitialEtState();
      state.selectedCoord = "C2";
      state.selectionEndCoord = "C2";
      const updatedRecords: Array<{ coord: string; value: string }> = [];
      const viewport = renderEtSpreadsheetCanvas(
        state,
        () => {},
        (coord, value) => updatedRecords.push({ coord, value })
      ) as unknown as HarnessElement;
      harnessDoc.body.appendChild(viewport);

      const formulaInput = viewport.querySelector<HarnessElement>(".et-formula-input")!;
      formulaInput.focus();
      formulaInput.value = "=SUM(B2:B5)";
      formulaInput.dispatchEvent(createDomEvent("input"));

      harnessWin.dispatchEvent(createDomEvent("wo:flush-active-cell-edit"));
      expect(state.sheets[0]!.cells.C2).toBe("=SUM(B2:B5)");
      expect(updatedRecords).toEqual([{ coord: "C2", value: "=SUM(B2:B5)" }]);
      expect(flushActiveEtCellEditSync()).toBe(false);
    });
  });

  describe("R10-16: 前导零编号与 >15 位长数字无损字符串精度", () => {
    it("isSafeLosslessNumericLiteral 准确放行安全数值并拒绝前导零与 >15 位有效数字", () => {
      expect(isSafeLosslessNumericLiteral("0")).toBe(true);
      expect(isSafeLosslessNumericLiteral("-0")).toBe(true);
      expect(isSafeLosslessNumericLiteral("0.0075")).toBe(true);
      expect(isSafeLosslessNumericLiteral("-123.45")).toBe(true);
      expect(isSafeLosslessNumericLiteral("123456789012345")).toBe(true);
      expect(isSafeLosslessNumericLiteral("1.23456789012345e10")).toBe(true);

      expect(isSafeLosslessNumericLiteral("001234")).toBe(false);
      expect(isSafeLosslessNumericLiteral("-00123")).toBe(false);
      expect(isSafeLosslessNumericLiteral("012.34")).toBe(false);
      expect(isSafeLosslessNumericLiteral("1234567890123456")).toBe(false);
      expect(isSafeLosslessNumericLiteral("123456789012345678")).toBe(false);
      expect(isSafeLosslessNumericLiteral("1234567890123456.78")).toBe(false);
      expect(isSafeLosslessNumericLiteral("1.234567890123456e10")).toBe(false);
    });

    it("公式引用 (=A2, =LEN(A2))、数字格式、状态栏统计、剪贴板与 .xlsx 往返保持无损字符串", async () => {
      const sheet: EtWorksheetData = {
        sheetName: "PrecisionSheet",
        cells: {
          A2: "001234",
          A3: "123456789012345678",
          A4: "1234567890123456.78",
          B2: "=A2",
          C2: "=LEN(A2)",
          B3: "=A3",
          C3: "=LEN(A3)",
          B4: "=A4",
          C4: "=LEN(A4)",
          D2: "100"
        },
        styles: {
          A2: { numFmt: "comma" },
          A3: { numFmt: "number", decimalPlaces: 2 },
          A4: { numFmt: "currency", decimalPlaces: 2 }
        },
        merges: {}
      };

      expect(evaluateFormulaCellWithAst("B2", sheet.cells)).toBe("001234");
      expect(evaluateFormulaCellWithAst("C2", sheet.cells)).toBe("6");
      expect(evaluateFormulaCellWithAst("B3", sheet.cells)).toBe("123456789012345678");
      expect(evaluateFormulaCellWithAst("C3", sheet.cells)).toBe("18");
      expect(evaluateFormulaCellWithAst("B4", sheet.cells)).toBe("1234567890123456.78");
      expect(evaluateFormulaCellWithAst("C4", sheet.cells)).toBe("19");

      expect(formatEtCellDisplayByNumFmt("001234", "comma").formattedText).toBe("001234");
      expect(formatEtCellDisplayByNumFmt("123456789012345678", "number", 2).formattedText).toBe("123456789012345678");
      expect(formatEtCellDisplayByNumFmt("1234567890123456.78", "currency", 2).formattedText).toBe("1234567890123456.78");

      const state = createInitialEtState();
      state.sheets = [sheet];
      state.activeSheetIndex = 0;
      state.selectedCoord = "A2";
      state.selectionEndCoord = "A4";
      const summaryOnlyText = computeWorksheetSummaryText(state);
      expect(summaryOnlyText).not.toContain("123456789012345680");

      const clipGrid = convertPlainClipboardTextToGrid("001234\t123456789012345678\t1234567890123456.78");
      const pasteSheet: EtWorksheetData = { sheetName: "Paste", cells: { A1: "123456789012345678" }, styles: {}, merges: {} };
      applyInterchangeGridToSheet(pasteSheet, "A1", convertPlainClipboardTextToGrid("5"), "add");
      expect(pasteSheet.cells.A1).toBe("123456789012345678");
      applyInterchangeGridToSheet(pasteSheet, "A2", clipGrid, "all");
      expect(pasteSheet.cells.A2).toBe("001234");
      expect(pasteSheet.cells.B2).toBe("123456789012345678");
      expect(pasteSheet.cells.C2).toBe("1234567890123456.78");

      const xlsxBytes = exportEtSheetsToXlsxBytes([sheet]);
      const zipFiles = await decodeZipArchive(xlsxBytes);
      const sheetXml = new TextDecoder("utf-8").decode(zipFiles.get("xl/worksheets/sheet1.xml")!);
      expect(sheetXml).toMatch(/<c r="A2"[^>]*\bt="s"/);
      expect(sheetXml).toMatch(/<c r="A3"[^>]*\bt="s"/);
      expect(sheetXml).toMatch(/<c r="A4"[^>]*\bt="s"/);

      const imported = await importXlsxBytesToEtSheets(xlsxBytes);
      const roundSheet = imported[0]!;
      expect(roundSheet.cells.A2).toBe("001234");
      expect(roundSheet.cells.A3).toBe("123456789012345678");
      expect(roundSheet.cells.A4).toBe("1234567890123456.78");
      expect(evaluateFormulaCellWithAst("B3", roundSheet.cells)).toBe("123456789012345678");
    });
  });

  describe("R10-17: 表单汇总 .csv/.xlsx 防公式注入、CSV 文本往返保护与弹窗焦点循环陷阱", () => {
    it("表单汇总导出 .csv 与 .xlsx 对 [=+\\-@] 前置单引号转义并保留合法负数值 -123.45", async () => {
      expect(sanitizeFormulaInjectionCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
      expect(sanitizeFormulaInjectionCell("  +SUM(A1:A5)")).toBe("'  +SUM(A1:A5)");
      expect(sanitizeFormulaInjectionCell("\t@WEBSERVICE(\"https://x.test\")")).toBe("'\t@WEBSERVICE(\"https://x.test\")");
      expect(sanitizeFormulaInjectionCell("-2+3")).toBe("'-2+3");
      expect(sanitizeFormulaInjectionCell("-123.45")).toBe("-123.45");
      expect(escapeRfc4180Cell('=HYPERLINK("https://evil.test","click,me")')).toBe(
        `"'=HYPERLINK(""https://evil.test"",""click,me"")"`
      );

      const rows: FormSubmissionRowDto[] = [
        {
          id: "sub-1",
          resultNumber: 1,
          submitterLabel: "=ATTACKER()",
          submittedAt: "2026-11-25 10:00",
          fields: {
            备注: "=CMD|' /C calc'!A0",
            盈亏额: "-123.45",
            外链: " @SUM(1,2)"
          },
          fieldOrder: ["备注", "盈亏额", "外链"]
        }
      ];

      const csvBody = buildFormSubmissionsUtf8CsvContent(rows);
      expect(csvBody).toContain("'=ATTACKER()");
      expect(csvBody).toContain("'=CMD|' /C calc'!A0");
      expect(csvBody).toContain(",-123.45,");
      expect(csvBody).toContain("' @SUM(1,2)");

      const xlsxBytes = await buildFormSummaryXlsxBytes(rows);
      const zipFiles = await decodeZipArchive(xlsxBytes);
      const sheetXml = new TextDecoder("utf-8").decode(zipFiles.get("xl/worksheets/sheet1.xml")!);
      expect(sheetXml).not.toContain("<f>");
      expect(sheetXml).toMatch(/<c r="B2"[^>]*\bt="s"/);
      expect(sheetXml).toMatch(/<c r="D2"[^>]*\bt="s"/);
      expect(sheetXml).toContain("<v>-123.45</v>");
    });

    it("decodeCsvBytesToEtSheet 与 serializeEtSheetToRfc4180Csv 保护前置单引号与 = 开头文本往返不损毁为 #NAME?", () => {
      const rawCsv = "=== 季度分隔 ===,=not_a_formula,'=CMD|' /C calc'!A0,001234\r\n普通文本,=foo_bar,'0099,123456789012345678";
      const decoded = decodeCsvBytesToEtSheet(new TextEncoder().encode(rawCsv), "security_roundtrip.csv");

      expect(evaluateCellDisplayValue("A1", decoded.cells)).toBe("=== 季度分隔 ===");
      expect(evaluateCellDisplayValue("B1", decoded.cells)).toBe("=not_a_formula");
      expect(evaluateCellDisplayValue("C1", decoded.cells)).toBe("=CMD|' /C calc'!A0");
      expect(evaluateCellDisplayValue("D1", decoded.cells)).toBe("001234");
      expect(evaluateCellDisplayValue("B2", decoded.cells)).toBe("=foo_bar");

      const reSerialized = serializeEtSheetToRfc4180Csv(decoded);
      expect(reSerialized).not.toContain("#NAME?");
      expect(reSerialized).not.toContain("#ERROR!");
      expect(reSerialized).toBe(rawCsv);

      const secondPass = decodeCsvBytesToEtSheet(encodeEtSheetToCsvBytes(decoded), "security_roundtrip.csv");
      expect(evaluateCellDisplayValue("B1", secondPass.cells)).toBe("=not_a_formula");
      expect(evaluateCellDisplayValue("C1", secondPass.cells)).toBe("=CMD|' /C calc'!A0");
      expect(serializeEtSheetToRfc4180Csv(secondPass)).toBe(rawCsv);
    });

    it("createBaseModalShell 实现 Tab / Shift+Tab 焦点循环陷阱并在关闭后归还原焦点", () => {
      const triggerButton = harnessDoc.createElement("button");
      triggerButton.textContent = "打开汇总弹窗";
      harnessDoc.body.appendChild(triggerButton);
      triggerButton.focus();
      expect(harnessDoc.activeElement).toBe(triggerButton);

      const { modal, closeModal } = createBaseModalShell("表单汇总", 480);
      const inputField = harnessDoc.createElement("input");
      const confirmButton = harnessDoc.createElement("button");
      confirmButton.textContent = "确定";
      (modal as unknown as HarnessElement).append(inputField, confirmButton);

      const closeBtn = (modal as unknown as HarnessElement).querySelector(".ds-modal-close-btn")!;
      expect(harnessDoc.activeElement).toBe(closeBtn);

      harnessWin.dispatchEvent(createDomEvent("keydown", { key: "Tab", shiftKey: true }));
      expect(harnessDoc.activeElement).toBe(confirmButton);

      harnessWin.dispatchEvent(createDomEvent("keydown", { key: "Tab", shiftKey: false }));
      expect(harnessDoc.activeElement).toBe(closeBtn);

      closeModal();
      expect(harnessDoc.querySelector(".ds-modal-backdrop")).toBeNull();
      expect(harnessDoc.activeElement).toBe(triggerButton);
    });
  });
});
