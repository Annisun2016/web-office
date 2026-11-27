import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  isExcelOleObject,
  convertBase64ToUint8Array,
  convertUint8ArrayToBase64,
  extractXlsxBytesFromOleElement,
  createFallbackWorksheetData,
  evaluateSheetCellDisplay,
  buildInPlaceSpreadsheetEditorHtml,
  commitInPlaceOleSpreadsheet,
  type InPlaceOleSession
} from "../WriterInPlaceOleActivationEngine";
import type { EtWorksheetData } from "../EtSpreadsheetCanvas";

type MockChild = MockDomNode | MockTextNode;

class MockTextNode {
  public nodeType = 3;
  public parentNode: MockDomNode | null = null;
  public nodeValue: string;

  constructor(text: string) {
    this.nodeValue = text;
  }

  get textContent(): string {
    return this.nodeValue;
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx !== -1) this.parentNode.childNodes.splice(idx, 1);
      this.parentNode = null;
    }
  }
}

class MockDomNode {
  public tagName: string;
  public attributes: Map<string, string> = new Map();
  public childNodes: MockChild[] = [];
  public parentNode: MockDomNode | null = null;
  public nodeType = 1;

  constructor(tagName: string, text = "") {
    this.tagName = tagName.toUpperCase();
    if (text) {
      this.appendChild(new MockTextNode(text));
    }
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name.toLowerCase(), value);
  }

  public appendChild<T extends MockChild>(child: T): T {
    child.remove();
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  public querySelector<T = Element>(selector: string): T | null {
    if (selector === "a[href]") {
      for (const child of this.childNodes) {
        if (child instanceof MockDomNode && child.tagName === "A" && child.attributes.has("href")) {
          return child as unknown as T;
        }
      }
    }
    return null;
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx !== -1) {
        this.parentNode.childNodes.splice(idx, 1);
      }
      this.parentNode = null;
    }
  }
}

describe("WriterInPlaceOleActivationEngine - OLE 嵌入式对象原位激活与双向编辑", () => {
  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: (tag: string) => new MockDomNode(tag),
      getElementById: () => null
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("isExcelOleObject 应正确识别各种 Excel OLE 对象", () => {
    const validEl = new MockDomNode("SPAN");
    validEl.setAttribute("data-wo-ole-object", "1");
    validEl.setAttribute("data-file-name", "FinanceReport.xlsx");
    expect(isExcelOleObject(validEl as unknown as HTMLElement)).toBe(true);

    const progIdEl = new MockDomNode("SPAN");
    progIdEl.setAttribute("data-wo-ole-object", "1");
    progIdEl.setAttribute("data-wo-prog-id", "Excel.Sheet.12");
    expect(isExcelOleObject(progIdEl as unknown as HTMLElement)).toBe(true);

    const invalidEl = new MockDomNode("SPAN");
    invalidEl.setAttribute("data-wo-ole-object", "1");
    invalidEl.setAttribute("data-file-name", "Manual.pdf");
    expect(isExcelOleObject(invalidEl as unknown as HTMLElement)).toBe(false);
  });

  it("convertBase64ToUint8Array 与 convertUint8ArrayToBase64 应对称编解码", () => {
    const raw = "Sample Spreadsheet Payload Content 123456";
    const base64 = btoa(raw);
    const bytes = convertBase64ToUint8Array(base64);
    expect(bytes.byteLength).toBe(raw.length);

    const encoded = convertUint8ArrayToBase64(bytes);
    expect(encoded).toBe(base64);

    const testEl = new MockDomNode("SPAN");
    testEl.setAttribute("data-wo-embed-data", base64);
    const extracted = extractXlsxBytesFromOleElement(testEl as unknown as HTMLElement);
    expect(extracted?.byteLength).toBe(bytes.byteLength);
  });

  it("evaluateSheetCellDisplay 应正确计算公式并回退普通文本", () => {
    const sheet: EtWorksheetData = {
      sheetName: "Test",
      cells: {
        A1: "100",
        A2: "250",
        A3: "=A1+A2",
        B1: "Hello"
      },
      styles: {}
    };

    expect(evaluateSheetCellDisplay("B1", sheet)).toBe("Hello");
    expect(evaluateSheetCellDisplay("A3", sheet)).toBe("350");
  });

  it("buildInPlaceSpreadsheetEditorHtml 生成包含公式栏与表格网格的 HTML", () => {
    const sheet = createFallbackWorksheetData("Q3财务表");
    const session: InPlaceOleSession = {
      oleElement: new MockDomNode("SPAN") as unknown as HTMLElement,
      fileName: "Q3财务表.xlsx",
      progId: "Excel.Sheet.12",
      embedTarget: "embeddings/q3.xlsx",
      sheets: [sheet],
      activeSheetIndex: 0
    };

    const html = buildInPlaceSpreadsheetEditorHtml(session);
    expect(html).toContain("wo-inplace-ole-box");
    expect(html).toContain("公式栏 fx:");
    expect(html).toContain("营业收入");
    expect(html).toContain("Q3财务表.xlsx");
    expect(html).toContain("wo-inplace-commit");
  });

  it("commitInPlaceOleSpreadsheet 正确重新打包 XLSX 二进制并回写到 DOM 元素", () => {
    const oleSpan = new MockDomNode("SPAN");
    oleSpan.setAttribute("data-wo-ole-object", "1");
    const downloadLink = new MockDomNode("A");
    downloadLink.setAttribute("href", "data:application/zip;base64,OLD_DATA");
    oleSpan.appendChild(downloadLink);

    const sheet = createFallbackWorksheetData();
    sheet.cells["B2"] = "9999";

    const session: InPlaceOleSession = {
      oleElement: oleSpan as unknown as HTMLElement,
      fileName: "Sheet.xlsx",
      progId: "Excel.Sheet.12",
      embedTarget: "embeddings/sheet.xlsx",
      sheets: [sheet],
      activeSheetIndex: 0
    };

    const result = commitInPlaceOleSpreadsheet(session);
    expect(result.success).toBe(true);
    expect(result.newByteLength).toBeGreaterThan(100);
    expect(result.newDataUrl).toContain("data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");

    expect(oleSpan.getAttribute("data-wo-embed-data")).toBeDefined();
    expect(downloadLink.getAttribute("href")).toBe(result.newDataUrl);
  });
});
