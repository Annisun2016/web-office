import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface NodeFsLike {
  readFileSync: (filePath: string, encoding: string) => string;
}

interface NodePathLike {
  resolve: (...parts: string[]) => string;
}

async function loadNodeFsAndPath(): Promise<{ fsMod: NodeFsLike; pathMod: NodePathLike }> {
  const fsSpec = "node:fs";
  const pathSpec = "node:path";
  const fsMod = (await import(/* @vite-ignore */ fsSpec)) as unknown as NodeFsLike;
  const pathMod = (await import(/* @vite-ignore */ pathSpec)) as unknown as NodePathLike;
  return { fsMod, pathMod };
}
import { escapeXml as escapeDocxXml } from "../docx/DocxXmlDom";
import { openMoveCopyWorksheetDialog } from "../EtDialogsAndDataTools";
import {
  buildEtFindReplaceBar,
  executeEtReplaceAllCells,
  executeEtReplaceSingleCell,
  replaceTextByCaseSetting
} from "../EtFindReplaceBar";
import { EtFormulaDependencyDag } from "../EtFormulaDependencyDag";
import { evaluateFormulaCellWithAst } from "../EtFormulaEvaluator";
import { EtSharedStringsCodec } from "../EtSharedStringsCodec";
import { EtSheetManager } from "../EtSheetManager";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  renderEtSpreadsheetCanvas,
  type EtSpreadsheetState,
  type EtWorksheetData
} from "../EtSpreadsheetCanvas";
import {
  deleteWorksheetAndInvalidateReferences,
  duplicateActiveWorksheet,
  renameWorksheetAndFixReferences
} from "../EtWorksheetActions";
import {
  buildConditionalFormattingXmlBlocks,
  buildDataValidationsXmlBlock
} from "../EtXlsxValidationAndCfCodec";
import { EtXlsxWorkbookCodec } from "../EtXlsxWorkbookCodec";
import { buildSlideCommentsPartXml } from "../PptxDeepMetadataCodec";
import { exportEtSheetsToXlsxBytes, importXlsxWorkbookFromBytes } from "../XlsxCodec";
import {
  MAX_ET_WORKSHEET_NAME_LENGTH,
  generateUniqueEtWorksheetName,
  sanitizeWorkbookSheetNamesForExport,
  sanitizeXml10Text,
  validateEtWorksheetName
} from "../Xml10Sanitizer";
import { decodeZipArchive } from "../ZipArchiveCodec";

const ROUND14_MODIFIED_ENGINE_FILES = [
  "src/engines/Xml10Sanitizer.ts",
  "src/engines/docx/DocxXmlDom.ts",
  "src/engines/XlsxCodec.ts",
  "src/engines/EtSharedStringsCodec.ts",
  "src/engines/EtXlsxValidationAndCfCodec.ts",
  "src/engines/EtXlsxWorkbookCodec.ts",
  "src/engines/PptxDeepMetadataCodec.ts",
  "src/engines/EtWorksheetActions.ts",
  "src/engines/EtSheetManager.ts",
  "src/engines/EtDialogsAndDataTools.ts",
  "src/engines/EtSpreadsheetCanvas.ts",
  "src/engines/EtFormulaEvaluator.ts",
  "src/engines/EtExtendedFunctions.ts",
  "src/engines/EtFormulaDependencyDag.ts",
  "src/engines/EtFindReplaceBar.ts"
];

class MiniDomElement {
  public readonly tagName: string;
  public id = "";
  public className = "";
  public textContent = "";
  public innerHTML = "";
  public type = "";
  public value = "";
  public placeholder = "";
  public title = "";
  public checked = false;
  public selected = false;
  public size = 0;
  public nodeType = 1;
  public parentElement: MiniDomElement | null = null;
  public readonly children: MiniDomElement[] = [];
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = { cssText: "", display: "" };
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: Record<string, unknown>) => void>>();

  public readonly classList = {
    add: (...tokens: string[]): void => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const tok of tokens) set.add(tok);
      this.className = Array.from(set).join(" ");
    },
    remove: (...tokens: string[]): void => {
      const drop = new Set(tokens);
      this.className = this.className.split(/\s+/).filter((item) => item && !drop.has(item)).join(" ");
    },
    toggle: (tok: string, force?: boolean): boolean => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      const shouldHave = force !== undefined ? force : !set.has(tok);
      if (shouldHave) set.add(tok);
      else set.delete(tok);
      this.className = Array.from(set).join(" ");
      return shouldHave;
    },
    contains: (tok: string): boolean => this.className.split(/\s+/).includes(tok)
  };

  public constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public setAttribute(attrName: string, attrVal: string): void {
    this.attrs.set(attrName, attrVal);
    if (attrName === "id") this.id = attrVal;
    if (attrName === "class") this.className = attrVal;
    if (attrName.startsWith("data-")) {
      const camel = attrName.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = attrVal;
    }
  }

  public getAttribute(attrName: string): string | null {
    if (attrName === "id" && this.id) return this.id;
    return this.attrs.get(attrName) ?? null;
  }

  public removeAttribute(attrName: string): void {
    this.attrs.delete(attrName);
    if (attrName.startsWith("data-")) {
      const camel = attrName.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }

  public appendChild<T extends MiniDomElement>(childNode: T): T {
    if (childNode.parentElement) {
      const idx = childNode.parentElement.children.indexOf(childNode);
      if (idx >= 0) childNode.parentElement.children.splice(idx, 1);
    }
    childNode.parentElement = this;
    this.children.push(childNode);
    if (this.tagName === "SELECT" && childNode.tagName === "OPTION" && (childNode.selected || !this.value)) {
      this.value = childNode.value;
    }
    return childNode;
  }

  public append(...nodes: Array<MiniDomElement | string>): void {
    for (const item of nodes) {
      if (typeof item === "string") {
        const txt = new MiniDomElement("#text");
        txt.nodeType = 3;
        txt.textContent = item;
        this.appendChild(txt);
      } else {
        this.appendChild(item);
      }
    }
  }

  public remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  public addEventListener(evType: string, handler: (ev: Record<string, unknown>) => void): void {
    const list = this.listeners.get(evType) ?? [];
    list.push(handler);
    this.listeners.set(evType, list);
  }

  public dispatchEvent(evObj: { type?: string }): boolean {
    for (const fn of this.listeners.get(evObj.type ?? "") ?? []) {
      fn(evObj as Record<string, unknown>);
    }
    return true;
  }

  public click(): void {
    this.dispatchEvent({ type: "click" });
  }

  public focus(): void {}
  public select(): void {}
  public scrollIntoView(): void {}

  private matchesSimpleSegment(segment: string): boolean {
    let rem = segment.trim();
    if (!rem) return false;
    if (rem.startsWith("#")) return this.id === rem.slice(1);
    const attrMatch = rem.match(/\[([^\]=]+)(?:="([^"]*)")?\]/);
    if (attrMatch) {
      rem = rem.replace(attrMatch[0], "");
      const attrKey = attrMatch[1]!;
      const expectedVal = attrMatch[2];
      const actualVal = attrKey === "type" ? this.type || this.getAttribute("type") : this.getAttribute(attrKey);
      if (expectedVal !== undefined ? actualVal !== expectedVal : actualVal === null) return false;
    }
    const classes = Array.from(rem.matchAll(/\.([a-zA-Z0-9_-]+)/g)).map((matchItem) => matchItem[1]!);
    rem = rem.replace(/\.[a-zA-Z0-9_-]+/g, "");
    if (rem && this.tagName !== rem.toUpperCase()) return false;
    return classes.every((cls) => this.classList.contains(cls));
  }

  public querySelectorAll<T = MiniDomElement>(selector: string): T[] {
    const parts = selector.trim().split(/\s+/);
    const lastSeg = parts[parts.length - 1] ?? "";
    const ancestorSeg = parts.length > 1 ? parts[0] : null;
    const out: T[] = [];
    const walk = (node: MiniDomElement, hasMatchedAncestor: boolean): void => {
      const nextAnc = hasMatchedAncestor || (ancestorSeg !== null && node.matchesSimpleSegment(ancestorSeg));
      if (node !== this && (ancestorSeg === null || hasMatchedAncestor) && node.matchesSimpleSegment(lastSeg)) {
        out.push(node as unknown as T);
      }
      for (const child of node.children) walk(child, nextAnc);
    };
    walk(this, false);
    return out;
  }

  public querySelector<T = MiniDomElement>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }
}

function installLightweightDomStubs(): void {
  const head = new MiniDomElement("head");
  const body = new MiniDomElement("body");
  const docStub = {
    head,
    body,
    activeElement: body,
    documentElement: new MiniDomElement("html"),
    createElement: (tag: string) => new MiniDomElement(tag),
    createTextNode: (txt: string) => Object.assign(new MiniDomElement("#text"), { nodeType: 3, textContent: txt }),
    createDocumentFragment: () => new MiniDomElement("fragment"),
    getElementById: (idVal: string) => body.querySelector(`#${idVal}`) ?? head.querySelector(`#${idVal}`),
    querySelector: (sel: string) => body.querySelector(sel) ?? head.querySelector(sel),
    querySelectorAll: (sel: string) => [...head.querySelectorAll(sel), ...body.querySelectorAll(sel)],
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
  const emptyBundle = { pinyinMap: {}, polyphoneWords: {}, secPhrases: {}, firRules: [], wordFreq: {}, wordArtPresets: [], themes: [] };
  vi.stubGlobal("fetch", () => Promise.resolve({ ok: true, json: () => Promise.resolve(emptyBundle) }));
  vi.stubGlobal("document", docStub);
  vi.stubGlobal("window", {
    document: docStub,
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: { getItem: () => null, setItem: () => undefined },
    requestAnimationFrame: () => 1,
    setTimeout: () => 1,
    clearTimeout: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  });
}

function assertStrictXml10WellFormed(xmlText: string): void {
  // 1. 零 XML 1.0 禁止控制字符
  expect(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/.test(xmlText)).toBe(false);

  // 2. 零孤立高低代理项
  for (let i = 0; i < xmlText.length; i += 1) {
    const code = xmlText.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < xmlText.length ? xmlText.charCodeAt(i + 1) : 0;
      expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
      i += 1;
    } else {
      expect(code >= 0xdc00 && code <= 0xdfff).toBe(false);
    }
  }

  // 3. 严格标签栈与属性引号闭合及实体合法性校验
  const tagStack: string[] = [];
  let cursor = 0;
  while (cursor < xmlText.length) {
    const ltIdx = xmlText.indexOf("<", cursor);
    const textChunk = ltIdx < 0 ? xmlText.slice(cursor) : xmlText.slice(cursor, ltIdx);
    const strippedEntities = textChunk.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, "");
    expect(strippedEntities.includes("&")).toBe(false);
    expect(strippedEntities.includes(">")).toBe(false);
    if (ltIdx < 0) break;

    if (xmlText.startsWith("<?", ltIdx)) {
      const endPi = xmlText.indexOf("?>", ltIdx + 2);
      expect(endPi).toBeGreaterThan(ltIdx);
      cursor = endPi + 2;
      continue;
    }
    let quoteChar = "";
    let gtIdx = -1;
    for (let i = ltIdx + 1; i < xmlText.length; i += 1) {
      const ch = xmlText[i]!;
      if (quoteChar) {
        expect(ch).not.toBe("<");
        if (ch === quoteChar) quoteChar = "";
      } else if (ch === '"' || ch === "'") {
        quoteChar = ch;
      } else if (ch === ">") {
        gtIdx = i;
        break;
      }
    }
    expect(quoteChar).toBe("");
    expect(gtIdx).toBeGreaterThan(ltIdx);
    const inside = xmlText.slice(ltIdx + 1, gtIdx).trim();
    const attrRemoved = inside.replace(/"([^"]*)"|'([^']*)'/g, (_, dq: string | undefined, sq: string | undefined) => {
      const val = dq ?? sq ?? "";
      const rest = val.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, "");
      expect(rest.includes("&")).toBe(false);
      return '""';
    });
    expect(attrRemoved.includes('"') && attrRemoved.replace(/""/g, "").includes('"')).toBe(false);

    if (inside.startsWith("/")) {
      const closeName = inside.slice(1).trim();
      expect(tagStack.pop()).toBe(closeName);
    } else if (!inside.endsWith("/")) {
      const openName = inside.split(/[\s/]/)[0]!;
      tagStack.push(openName);
    }
    cursor = gtIdx + 1;
  }
  expect(tagStack).toEqual([]);
}

function countEffectiveBodyLines(lines: readonly string[], startLine: number, endLine: number): number {
  let effectiveCount = 0;
  for (let i = startLine + 1; i < endLine; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed !== "" && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) {
      effectiveCount += 1;
    }
  }
  return effectiveCount;
}

describe("Round 14 (R14-14 ~ R14-20): OOXML XML 1.0 合规、工作表名守卫、公式环路内核与查找替换加固", () => {
  beforeEach(() => {
    installLightweightDomStubs();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("R14-14: XML 1.0 非法控制字符与孤立 UTF-16 代理项清洗 + EtXlsxWorkbookCodec 属性引号转义", () => {
    it("sanitizeXml10Text 剥离禁止控制字符与孤立高低代理项，完整保留空白与合法 Emoji 代理对", () => {
      const dirty =
        "A\x00\x01\x08B\tC\nD\x0B\x0CE\rF\x0E\x1FG\uD800孤高\uDC00孤低\uD83D\uDE00🚀\uD83D\uD83D\uDE80\uFFFE\uFFFFZ";
      const cleaned = sanitizeXml10Text(dirty);
      expect(cleaned).toBe("AB\tC\nDE\rFG孤高孤低😀🚀🚀Z");
    });

    it("六个 OOXML 转义出口全部剥离非法字符且 EtXlsxWorkbookCodec 转义单双引号保证严格 XML 1.0 良构", async () => {
      const poison = `Title\x00\x07\x0B\x1F "Quote" & 'Single' <Tag> \uD800 \uDC00 😀 \uFFFF`;

      const docxEscaped = escapeDocxXml(poison);
      assertStrictXml10WellFormed(`<w:t val="${docxEscaped}">${docxEscaped}</w:t>`);

      const sst = new EtSharedStringsCodec();
      sst.addString(poison);
      assertStrictXml10WellFormed(sst.encodeToXml());

      const sheetWithDvCf: EtWorksheetData = {
        sheetName: "Sheet1",
        cells: { A1: poison, B1: `="ok\x01\uD800"` },
        styles: {},
        comments: { A1: poison },
        hyperlinks: { A1: `https://example.com/?q=${poison}` },
        runtimeObjects: {
          tables: [],
          sparklines: {},
          slicers: [],
          floatingObjects: [],
          pivotTables: [],
          conditionalRules: [{ id: "cf1", range: "A1:B2", mode: "formula", formulaExpr: `=A1="${poison}"` }],
          validationRules: {
            A1: {
              type: "LIST",
              formula1: `Opt1\x02,Opt2\uDFFF`,
              inputTitle: poison,
              inputMessage: poison,
              errorTitle: poison,
              errorMessage: poison
            }
          }
        }
      };
      const dvXml = buildDataValidationsXmlBlock(sheetWithDvCf);
      const cfXml = buildConditionalFormattingXmlBlocks(sheetWithDvCf, () => 0);
      assertStrictXml10WellFormed(`<root>${dvXml}${cfXml}</root>`);

      const xlsxBytes = exportEtSheetsToXlsxBytes([sheetWithDvCf]);
      const zipFiles = await decodeZipArchive(xlsxBytes);
      for (const [entryName, entryBytes] of zipFiles.entries()) {
        if (entryName.endsWith(".xml") || entryName.endsWith(".rels")) {
          assertStrictXml10WellFormed(new TextDecoder("utf-8").decode(entryBytes));
        }
      }

      const fakeSheetMgr = {
        getSheets: () => [
          { id: "s1", name: `Sales "Q1" & 'Q2' Plan\x00\uD800`, visibility: "VISIBLE" as const }
        ]
      } as unknown as EtSheetManager;
      const wbXml = EtXlsxWorkbookCodec.encodeWorkbookXml(fakeSheetMgr);
      expect(wbXml).toContain("&quot;Q1&quot;");
      expect(wbXml).toContain("&apos;Q2&apos;");
      assertStrictXml10WellFormed(wbXml);

      const pptxCommentsXml = buildSlideCommentsPartXml([
        { id: "c1", author: "Tester", text: poison, createdAt: `2026-11-25\x00"bad"` }
      ]);
      assertStrictXml10WellFormed(pptxCommentsXml);
    });
  });

  describe("R14-15 & R14-16: ECMA-376 工作表名校验/唯一生成/导出同步与全入口守卫", () => {
    it("validateEtWorksheetName 精确拦截空名、>31 字符、非法符号、首尾单引号、History 保留字与大小写重名", () => {
      expect(validateEtWorksheetName("   ", []).reason).toBe("empty");
      expect(validateEtWorksheetName("A".repeat(32), []).reason).toBe("too_long");
      for (const badChar of [":", "\\", "/", "?", "*", "[", "]"]) {
        expect(validateEtWorksheetName(`Tab${badChar}1`, []).reason).toBe("invalid_chars");
      }
      expect(validateEtWorksheetName("'LeadingQuote", []).reason).toBe("edge_apostrophe");
      expect(validateEtWorksheetName("TrailingQuote'", []).reason).toBe("edge_apostrophe");
      expect(validateEtWorksheetName("Q1's Budget", []).valid).toBe(true);
      expect(validateEtWorksheetName("history", []).reason).toBe("reserved_history");
      expect(validateEtWorksheetName("HISTORY", []).reason).toBe("reserved_history");
      expect(validateEtWorksheetName("sheet1", ["Sheet1"]).reason).toBe("duplicate");
      expect(validateEtWorksheetName("sheet1", ["Sheet1"], 0).valid).toBe(true);
    });

    it("generateUniqueEtWorksheetName 与 sanitizeWorkbookSheetNamesForExport 保证合法唯一且严格 <= 31 字符", () => {
      const thirtyOne = "X".repeat(31);
      const dup1 = generateUniqueEtWorksheetName(thirtyOne, [thirtyOne]);
      expect(dup1.length).toBeLessThanOrEqual(MAX_ET_WORKSHEET_NAME_LENGTH);
      expect(dup1).toBe(`${"X".repeat(27)} (2)`);

      const historySafe = generateUniqueEtWorksheetName("History", []);
      expect(historySafe.toLowerCase()).not.toBe("history");

      const exported = sanitizeWorkbookSheetNamesForExport([
        "Sales:2026*Q1",
        "sales_2026_q1",
        "'History'",
        "B".repeat(40),
        "B".repeat(40)
      ]);
      expect(new Set(exported.map((item) => item.toLowerCase())).size).toBe(5);
      for (const nameItem of exported) {
        expect(validateEtWorksheetName(nameItem, []).valid).toBe(true);
      }
    });

    it("XlsxCodec 导出非法/超长/重名工作表时同步对齐 workbook.xml、Print_Area 与局部/全局命名区域", async () => {
      const sheets: EtWorksheetData[] = [
        {
          sheetName: "Rev:2026*Q1",
          cells: { A1: "100" },
          styles: {},
          printSetup: { printArea: "A1:B5", printTitleRows: "1:1" }
        },
        {
          sheetName: "Summary",
          cells: { A1: "='Rev:2026*Q1'!A1+TaxRate" },
          styles: {}
        },
        {
          sheetName: "SUMMARY",
          cells: { A1: "200" },
          styles: {}
        }
      ];
      const bytes = exportEtSheetsToXlsxBytes(sheets, {
        "Rev:2026*Q1!LocalMetric": "='Rev:2026*Q1'!$A$1",
        TaxRate: "='Rev:2026*Q1'!$A$1*0.1"
      });
      const files = await decodeZipArchive(bytes);
      const wbXml = new TextDecoder("utf-8").decode(files.get("xl/workbook.xml")!);
      assertStrictXml10WellFormed(wbXml);
      expect(wbXml).toContain('name="Rev_2026_Q1"');
      expect(wbXml).toContain('name="SUMMARY (2)"');
      expect(wbXml).toContain("Rev_2026_Q1");
      expect(wbXml).toContain("$A$1:$B$5");
      expect(wbXml).not.toContain("Rev:2026*Q1");

      const reimported = await importXlsxWorkbookFromBytes(bytes);
      expect(reimported.sheets.map((sh) => sh.sheetName)).toEqual(["Rev_2026_Q1", "Summary", "SUMMARY (2)"]);
      expect(reimported.definedNames["Rev_2026_Q1!LocalMetric"]).toContain("Rev_2026_Q1");
      const allMap = Object.fromEntries(reimported.sheets.map((sh) => [sh.sheetName, sh.cells]));
      expect(evaluateFormulaCellWithAst("A1", reimported.sheets[1].cells, false, 0, allMap, reimported.definedNames)).toBe("110");
    });

    it("重命名、建立副本、EtSheetManager、InsertSheet 与底部 + 按钮全入口杜绝重名与超长", () => {
      const state: EtSpreadsheetState = {
        ...createInitialEtState(),
        activeSheetIndex: 0,
        sheets: [
          { sheetName: "Sheet1", cells: {}, styles: {} },
          { sheetName: "Sheet2", cells: {}, styles: {} }
        ]
      };

      expect(renameWorksheetAndFixReferences(state, 0, "History").ok).toBe(false);
      expect(renameWorksheetAndFixReferences(state, 0, "'BadQuote").ok).toBe(false);
      expect(renameWorksheetAndFixReferences(state, 0, "N".repeat(32)).ok).toBe(false);

      // 删除 Sheet1 后仅剩 Sheet2：点击底部 + 按钮和执行 InsertSheet 绝不能造出两个同名 Sheet2
      expect(deleteWorksheetAndInvalidateReferences(state, 0).ok).toBe(true);
      expect(state.sheets.map((sh) => sh.sheetName)).toEqual(["Sheet2"]);

      const viewport = renderEtSpreadsheetCanvas(state, () => undefined, () => undefined);
      document.body.appendChild(viewport);
      const tabButtons = Array.from(viewport.querySelectorAll<HTMLButtonElement>(".et-sheet-tabs-bar button"));
      const plusBtn = tabButtons[tabButtons.length - 1]!;
      plusBtn.click();
      expect(state.sheets.map((sh) => sh.sheetName)).toEqual(["Sheet2", "Sheet3"]);

      applyCommandToEtSpreadsheet(state, "InsertSheet");
      expect(state.sheets.map((sh) => sh.sheetName)).toEqual(["Sheet2", "Sheet3", "Sheet4"]);

      // 超长表名建立副本（duplicateActiveWorksheet & openMoveCopyWorksheetDialog）严格 <= 31 且去重
      expect(renameWorksheetAndFixReferences(state, 0, "L".repeat(31)).ok).toBe(true);
      state.activeSheetIndex = 0;
      const dupName = duplicateActiveWorksheet(state);
      expect(dupName.length).toBeLessThanOrEqual(31);
      expect(validateEtWorksheetName(dupName, []).valid).toBe(true);

      for (let round = 0; round < 2; round += 1) {
        state.activeSheetIndex = 0;
        openMoveCopyWorksheetDialog(state, () => undefined);
        const modal = document.getElementById("et-native-business-dialog")!;
        const checkbox = modal.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
        checkbox.checked = true;
        const buttons = modal.querySelectorAll<HTMLButtonElement>("button");
        buttons[buttons.length - 1]!.click();
      }
      const allNamesLower = state.sheets.map((sh) => sh.sheetName.toLowerCase());
      expect(new Set(allNamesLower).size).toBe(state.sheets.length);
      for (const sh of state.sheets) {
        expect(sh.sheetName.length).toBeLessThanOrEqual(31);
      }

      const mgr = new EtSheetManager(["Sheet1"]);
      expect(mgr.renameSheet(0, "History")).toBe(false);
      expect(mgr.renameSheet(0, "A".repeat(32))).toBe(false);
      expect(mgr.renameSheet(0, "'Quoted'")).toBe(false);
      const added = mgr.addSheet("Bad:Name?" + "Z".repeat(35));
      expect(added.name.length).toBeLessThanOrEqual(31);
      expect(validateEtWorksheetName(added.name, []).valid).toBe(true);
    });
  });

  describe("R14-17 ~ R14-19: 作用域名称环检测、防吞 #CIRCULAR!、防 memo 污染与 DAG 自环修复", () => {
    it("R14-17: 局部作用域名称自引用、全局名称互引及 INDIRECT 名称环立即返回 #CIRCULAR! 且不误伤跨表同名名称", () => {
      const sheet1Cells: Record<string, string> = {
        A1: "=TaxRate",
        A2: "=N1",
        A3: '=INDIRECT("N1")'
      };
      const sheet2Cells: Record<string, string> = {
        A1: "=TaxRate"
      };
      const allSheets = { Sheet1: sheet1Cells, Sheet2: sheet2Cells };
      const cyclicNames: Record<string, string> = {
        "Sheet1!TaxRate": "=TaxRate+1",
        "Sheet2!TaxRate": "=0.08",
        N1: "=N2+1",
        N2: "=N1+1"
      };

      expect(evaluateFormulaCellWithAst("A1", sheet1Cells, false, 0, allSheets, cyclicNames, { currentSheetName: "Sheet1" })).toBe("#CIRCULAR!");
      expect(evaluateFormulaCellWithAst("A2", sheet1Cells, false, 0, allSheets, cyclicNames, { currentSheetName: "Sheet1" })).toBe("#CIRCULAR!");
      expect(evaluateFormulaCellWithAst("A3", sheet1Cells, false, 0, allSheets, cyclicNames, { currentSheetName: "Sheet1" })).toBe("#CIRCULAR!");
      expect(evaluateFormulaCellWithAst("A1", sheet2Cells, false, 0, allSheets, cyclicNames, { currentSheetName: "Sheet2" })).toBe("0.08");

      const crossScopedNames: Record<string, string> = {
        "Sheet1!Rate": "=Sheet2!Rate+0.02",
        "Sheet2!Rate": "=0.05"
      };
      const s1: Record<string, string> = { B1: "=Rate" };
      expect(evaluateFormulaCellWithAst("B1", s1, false, 0, { Sheet1: s1, Sheet2: {} }, crossScopedNames, { currentSheetName: "Sheet1" })).toBe("0.07");
    });

    it("R14-18: COUNT/COUNTA/COUNTBLANK/COUNTIF(S)/SUMIF(S)/AVERAGEIF(S) 与 IFERROR 直透 #CIRCULAR! 严禁吞没", () => {
      const cells: Record<string, string> = {
        A1: "=A1",
        A2: "10",
        A3: "",
        B1: "1",
        B2: "1",
        B3: "0",
        C1: "=COUNT(A1:A3)",
        C2: "=COUNTA(A1:A3)",
        C3: "=COUNTBLANK(A1:A3)",
        C4: '=COUNTIF(A1:A3, ">0")',
        C5: '=COUNTIFS(A1:A3, ">0", B1:B3, 1)',
        C6: "=SUMIF(B1:B3, 1, A1:A3)",
        C7: "=SUMIFS(A1:A3, B1:B3, 1)",
        C8: "=AVERAGEIF(B1:B3, 1, A1:A3)",
        C9: "=AVERAGEIFS(A1:A3, B1:B3, 1)",
        C10: "=IFERROR(A1, 999)",
        C11: "=IFERROR(1/0, 42)"
      };
      for (let idx = 1; idx <= 10; idx += 1) {
        expect(evaluateFormulaCellWithAst(`C${idx}`, cells)).toBe("#CIRCULAR!");
      }
      expect(evaluateFormulaCellWithAst("C11", cells)).toBe("42");
    });

    it("R14-18: 未闭合祖先严禁污染 memo 且多分支环缓存 #CIRCULAR! 消除 O(2^N) 指数卡死", () => {
      const trickyCycleCells: Record<string, string> = {
        A1: "=B1+D1",
        B1: "=C1",
        C1: "=A1",
        D1: "=IF(ISERROR(C1), 42, 0)"
      };
      expect(evaluateFormulaCellWithAst("A1", trickyCycleCells)).toBe("#CIRCULAR!");
      expect(evaluateFormulaCellWithAst("D1", trickyCycleCells)).toBe("#CIRCULAR!");

      const expCells: Record<string, string> = {};
      const totalLayers = 35;
      for (let i = 1; i < totalLayers; i += 1) {
        expCells[`A${i}`] = `=A${i + 1}+A${i + 1}`;
      }
      expCells[`A${totalLayers}`] = "=A1+A1";

      const startMs = performance.now();
      const result = evaluateFormulaCellWithAst("A1", expCells);
      const elapsedMs = performance.now() - startMs;
      expect(result).toBe("#CIRCULAR!");
      expect(elapsedMs).toBeLessThan(200);
    });

    it("R14-19: EtFormulaDependencyDag 准确检出 A1=\"=A1\" 直接自环并将环路及下游节点追加至拓扑序列尾部", () => {
      const dag = new EtFormulaDependencyDag();
      expect(dag.setDependencies("A1", ["A1"])).toBe(false);
      expect(dag.detectCycle("A1")).toBe(true);
      expect(dag.getDirectDependencies("A1")).toEqual(["A1"]);

      const dag2 = new EtFormulaDependencyDag();
      expect(dag2.setDependencies("Y1", ["X1"])).toBe(true);
      expect(dag2.setDependencies("B1", ["Y1", "B2"])).toBe(true);
      expect(dag2.setDependencies("B2", ["B1"])).toBe(false);
      expect(dag2.setDependencies("C1", ["B2"])).toBe(false);

      const order = dag2.getAffectedCellsInOrder(["X1"]);
      expect(order[0]).toBe("Y1");
      expect(order.slice(1)).toEqual(["B1", "B2", "C1"]);
    });
  });

  describe("R14-20: EtFindReplaceBar 防 $ 正则宏注入、保护底层公式、会话只读锁与保存回调", () => {
    it("replaceTextByCaseSetting 对 $100 / $& / $$ / $' 保持 100% 字面量，绝不展开正则替换宏", () => {
      expect(replaceTextByCaseSetting("Price: 10", "10", "$100")).toBe("Price: $100");
      expect(replaceTextByCaseSetting("Price: 10", "10", "$& / $$ / $'")).toBe("Price: $& / $$ / $'");
    });

    it("公式单元格仅在公式源码本身命中时替换，防止显示值破坏底层公式或虚报替换数，并正确触发保存回调", () => {
      const state: EtSpreadsheetState = {
        ...createInitialEtState(),
        activeSheetIndex: 0,
        sheets: [
          {
            sheetName: "Sheet1",
            cells: {
              B1: "5",
              B2: "5",
              A1: "=SUM(B1:B2)",
              A2: "Item 10"
            },
            styles: {}
          }
        ]
      };

      const beforeSpy = vi.fn();
      const mutateSpy = vi.fn();

      const formulaOnlyState: EtSpreadsheetState = {
        ...state,
        sheets: [{ sheetName: "Sheet1", cells: { B1: "5", B2: "5", A1: "=SUM(B1:B2)" }, styles: {} }]
      };
      const zeroOutcome = executeEtReplaceAllCells(formulaOnlyState, 10, 5, "10", "$100", false, beforeSpy, mutateSpy);
      expect(zeroOutcome.replacedCount).toBe(0);
      expect(formulaOnlyState.sheets[0].cells.A1).toBe("=SUM(B1:B2)");
      expect(beforeSpy).not.toHaveBeenCalled();
      expect(mutateSpy).not.toHaveBeenCalled();

      const mixedOutcome = executeEtReplaceAllCells(state, 10, 5, "10", "$100", false, beforeSpy, mutateSpy);
      expect(mixedOutcome.replacedCount).toBe(1);
      expect(state.sheets[0].cells.A1).toBe("=SUM(B1:B2)");
      expect(state.sheets[0].cells.A2).toBe("Item $100");
      expect(beforeSpy).toHaveBeenCalledTimes(1);
      expect(mutateSpy).toHaveBeenCalledTimes(1);

      const didFormulaReplace = executeEtReplaceSingleCell(state, "A1", "B1:B2", "C1:C2", false, beforeSpy, mutateSpy);
      expect(didFormulaReplace).toBe(true);
      expect(state.sheets[0].cells.A1).toBe("=SUM(C1:C2)");
      expect(mutateSpy).toHaveBeenCalledTimes(2);
    });

    it("会话只读角色锁下拦截单格替换与全部替换（含真实查找替换栏按钮点击）", () => {
      const state: EtSpreadsheetState = {
        ...createInitialEtState(),
        activeSheetIndex: 0,
        sheets: [{ sheetName: "Sheet1", cells: { A1: "OldVal" }, styles: {} }]
      };
      const beforeSpy = vi.fn();
      const mutateSpy = vi.fn();
      const bar = buildEtFindReplaceBar(state, 10, 5, () => null, () => undefined, beforeSpy, mutateSpy);
      document.body.appendChild(bar);

      const inputs = bar.querySelectorAll<HTMLInputElement>("input");
      const findInput = inputs[0]!;
      const replaceInput = inputs[1]!;
      findInput.value = "OldVal";
      findInput.dispatchEvent(new Event("input"));
      replaceInput.value = "$999";
      replaceInput.dispatchEvent(new Event("input"));

      document.body.setAttribute("data-ds-editor-readonly", "true");
      const buttons = bar.querySelectorAll<HTMLButtonElement>("button");
      buttons[3]!.click();
      buttons[4]!.click();
      expect(state.sheets[0].cells.A1).toBe("OldVal");
      expect(beforeSpy).not.toHaveBeenCalled();
      expect(mutateSpy).not.toHaveBeenCalled();

      document.body.removeAttribute("data-ds-editor-readonly");
      bar.style.display = "flex";
      buttons[4]!.click();
      expect(state.sheets[0].cells.A1).toBe("$999");
      expect(beforeSpy).toHaveBeenCalledTimes(1);
      expect(mutateSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("Round 14 代码质量门禁：涉及的全部 15 个生产文件静态 AST 扫描", () => {
    it("所有函数/方法/构造器/箭头函数有效代码行数 <= 40 行、零 any、零空 catch、零占位符", async () => {
      const { fsMod, pathMod } = await loadNodeFsAndPath();
      const violations: string[] = [];
      for (const relPath of ROUND14_MODIFIED_ENGINE_FILES) {
        const absPath = pathMod.resolve(relPath);
        const sourceText = fsMod.readFileSync(absPath, "utf8");
        if (/\/\/\s*\.\.\.|\/\*\s*省略\s*\*\/|\bTODO\b|\bFIXME\b/.test(sourceText)) {
          violations.push(`${relPath}: forbidden placeholder comment`);
        }
        const lines = sourceText.split(/\r?\n/);
        const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.ES2022, true);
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
            const startPos = sf.getLineAndCharacterOfPosition(node.body.getStart(sf));
            const endPos = sf.getLineAndCharacterOfPosition(node.body.getEnd());
            const effLines = countEffectiveBodyLines(lines, startPos.line, endPos.line);
            if (effLines > 40) {
              violations.push(`${relPath}:${startPos.line + 1} function block has ${effLines} effective lines (> 40)`);
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(sf);
      }
      expect(violations).toEqual([]);
    });
  });
});
