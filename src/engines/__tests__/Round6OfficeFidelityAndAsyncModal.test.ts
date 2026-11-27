import { describe, expect, it } from "vitest";
import { confirmAsyncModal, promptAsyncModal } from "../AsyncModalDialog";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import {
  exportIncrementalAnnotatedPdfBytes,
  serializePagesSubsetToPdf14Bytes,
  type PdfPageModel
} from "../PdfAdvancedToolsEngine";
import { applyCommandToPdfZoom, setPdfAnnotationsHidden } from "../PdfReaderCanvas";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import { extractRealPdfPagesFromBinary } from "../WoContentRecognizeAndPdfStream";
import { setWppSlideMasterConfig, type WppSlideData } from "../WppPresentationCanvas";
import { exportEtSheetsToXlsxBytes, importXlsxBytesToEtSheets } from "../XlsxCodec";
import type { EtWorksheetData } from "../EtSpreadsheetCanvas";

class MockDomElement {
  tagName: string;
  id = "";
  type = "";
  value = "";
  textContent = "";
  style: { cssText: string } = { cssText: "" };
  dataset: Record<string, string> = {};
  parentNode: MockDomElement | null = null;
  readonly children: MockDomElement[] = [];
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: Record<string, unknown>) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  appendChild<TChild extends MockDomElement>(child: TChild): TChild {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: MockDomElement[]): void {
    for (const node of nodes) this.appendChild(node);
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  addEventListener(eventType: string, listener: (ev: Record<string, unknown>) => void): void {
    const list = this.listeners.get(eventType) ?? [];
    list.push(listener);
    this.listeners.set(eventType, list);
  }

  click(): void {
    for (const fn of this.listeners.get("click") ?? []) {
      fn({ target: this, preventDefault: () => {} });
    }
  }

  focus(): void {}
  select(): void {}

  findDescendant(predicate: (el: MockDomElement) => boolean): MockDomElement | null {
    for (const child of this.children) {
      if (predicate(child)) return child;
      const nested = child.findDescendant(predicate);
      if (nested) return nested;
    }
    return null;
  }
}

function installMinimalAsyncModalDom(): {
  body: MockDomElement;
  dispatchKey: (key: string) => void;
  restore: () => void;
} {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const body = new MockDomElement("body");
  const keyListeners: Array<(ev: Record<string, unknown>) => void> = [];
  const mockDoc = {
    body,
    createElement: (tag: string) => new MockDomElement(tag),
    getElementById: (targetId: string) => body.findDescendant((el) => el.id === targetId)
  };
  const mockWin = {
    addEventListener: (evType: string, fn: (ev: Record<string, unknown>) => void) => {
      if (evType === "keydown") keyListeners.push(fn);
    },
    removeEventListener: (evType: string, fn: (ev: Record<string, unknown>) => void) => {
      if (evType !== "keydown") return;
      const idx = keyListeners.indexOf(fn);
      if (idx >= 0) keyListeners.splice(idx, 1);
    }
  };
  (globalThis as unknown as { document: unknown }).document = mockDoc;
  (globalThis as unknown as { window: unknown }).window = mockWin;
  return {
    body,
    dispatchKey: (key: string) => {
      for (const fn of [...keyListeners]) {
        fn({ key, isComposing: false, preventDefault: () => {} });
      }
    },
    restore: () => {
      (globalThis as unknown as { document: unknown }).document = prevDoc;
      (globalThis as unknown as { window: unknown }).window = prevWin;
    }
  };
}

describe("Round 6 Office Kernel Fidelity & Non-blocking Async Modal Verification", () => {
  it("preserves zip-code leading zeros without injecting spurious quotePrefix single quotes and round-trips chart & scenarios in XLSX", async () => {
    const sourceSheet: EtWorksheetData = {
      sheetName: "Sales",
      cells: {
        A1: "00123",
        A2: "123456789012345678",
        A3: "'00999"
      },
      styles: {},
      isChartVisible: true,
      chartKind: "line",
      chartConfig: {
        kind: "line",
        title: "Q4 Trend",
        dataRange: "B1:B5",
        styleTheme: "ocean",
        showLegend: true,
        showDataLabels: true,
        rowColSwitched: false
      },
      scenarios: [
        { name: "BestCase", changingCells: { B2: "900" }, comment: "Optimistic" }
      ]
    };
    const xlsxBytes = exportEtSheetsToXlsxBytes([sourceSheet]);
    const restoredSheets = await importXlsxBytesToEtSheets(xlsxBytes);
    expect(restoredSheets).toHaveLength(1);
    expect(restoredSheets[0].cells.A1).toBe("00123");
    expect(restoredSheets[0].cells.A2).toBe("123456789012345678");
    expect(restoredSheets[0].cells.A3).toBe("'00999");
    expect(restoredSheets[0].isChartVisible).toBe(true);
    expect(restoredSheets[0].chartKind).toBe("line");
    expect(restoredSheets[0].chartConfig?.title).toBe("Q4 Trend");
    expect(restoredSheets[0].scenarios).toHaveLength(1);
    expect(restoredSheets[0].scenarios?.[0]?.name).toBe("BestCase");
  });

  it("preserves mixed Z-order stageLayers without clobbering picture imageUrl and keeps multiline speakerNotes in PPTX", async () => {
    setWppSlideMasterConfig({ aspectRatio: "4:3", themeBgColor: "#fef3c7" });
    const tinyPngDataUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const slides: WppSlideData[] = [
      {
        slideId: "slide-r6",
        headline: "Architecture",
        subtitle: "Overview",
        bullets: ["Point A"],
        speakerNotes: "First note line\nSecond note line\nThird note line",
        stageLayers: [
          {
            layerId: "lyr-shape-bottom",
            layerKind: "shape",
            leftPx: 40,
            topPx: 50,
            widthPx: 200,
            heightPx: 100,
            textContent: "Bottom Banner",
            fillHex: "#dbeafe"
          },
          {
            layerId: "lyr-pic-middle",
            layerKind: "picture",
            leftPx: 80,
            topPx: 70,
            widthPx: 160,
            heightPx: 120,
            imageUrl: tinyPngDataUrl,
            opacityPct: 85
          },
          {
            layerId: "lyr-tbl-top",
            layerKind: "table",
            leftPx: 120,
            topPx: 140,
            widthPx: 240,
            heightPx: 90,
            tableMatrix: [["K1", "V1"], ["K2", "V2"]]
          }
        ]
      }
    ];
    const pptxBytes = exportWppSlidesToPptxBytes(slides);
    const imported = await importPptxBytesToWppSlides(pptxBytes);
    expect(imported).toHaveLength(1);
    expect(imported[0].speakerNotes).toBe("First note line\nSecond note line\nThird note line");
    const layers = imported[0].stageLayers ?? [];
    expect(layers.map((item) => item.layerKind)).toEqual(["shape", "picture", "table"]);
    expect(layers.map((item) => item.layerId)).toEqual(["lyr-shape-bottom", "lyr-pic-middle", "lyr-tbl-top"]);
    expect(layers[1].imageUrl?.startsWith("data:image/png;base64,")).toBe(true);
    expect(layers[1].opacityPct).toBe(85);
    expect(layers[2].tableMatrix).toEqual([["K1", "V1"], ["K2", "V2"]]);
    setWppSlideMasterConfig(undefined);
  });

  it("round-trips dynamic data-wo-chart blocks, comment date/resolved/reply threads, and customXmlParts/embeddings in DOCX", async () => {
    const chartJson = JSON.stringify({
      title: "Revenue",
      categories: ["Q1", "Q2"],
      series: [{ name: "North", values: [120, 180], color: "#2563eb" }]
    }).replace(/"/g, "&quot;");
    const repliesJson = encodeURIComponent(
      JSON.stringify([{ id: "rep-1", author: "Bob", date: "2026-11-24T10:00:00Z", text: "Looks good" }])
    );
    const sourceHtml = [
      `<p>Contract clause <span data-wo-comment="Check amount" data-comment-author="Alice" data-comment-date="2026-11-23T08:30:00Z" data-wo-comment-resolved="1" data-wo-comment-replies="${repliesJson}">USD 50,000</span></p>`,
      `<div data-wo-chart="bar" data-wo-chart-data="${chartJson}">fallback</div>`
    ].join("");
    const docxBytes = exportWriterDocToDocxBytes(sourceHtml, {
      customXmlParts: [
        {
          itemId: "{11111111-2222-3333-4444-555555555555}",
          xmlContent: "<meta><dept>Legal</dept></meta>",
          partName: "customXml/item1.xml",
          propsPartName: "customXml/itemProps1.xml"
        }
      ],
      embeddings: [
        {
          relId: "rIdEmb1",
          partName: "embeddings/oleObject1.bin",
          fileName: "oleObject1.bin",
          progId: "Package",
          bytes: new Uint8Array([1, 2, 3, 4]),
          contentType: "application/vnd.openxmlformats-officedocument.oleObject"
        }
      ]
    });
    const imported = await importDocxBytesToWriterDoc(docxBytes);
    expect(imported.customXmlParts?.[0]?.xmlContent).toContain("<dept>Legal</dept>");
    expect(imported.embeddings?.get("word/embeddings/oleObject1.bin")).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(imported.html).toContain('data-wo-chart="bar"');
    expect(imported.html).toContain("Revenue");
    expect(imported.html).toContain('data-comment-date="2026-11-23T08:30:00Z"');
    expect(imported.html).toContain('data-wo-comment-resolved="1"');
    expect(decodeURIComponent(imported.html)).toContain("Looks good");
  });

  it("keeps PDF 1:1 physical pages (>35 lines), preserves original prefix via Incremental Update, and supports multiple incremental saves", async () => {
    const longParas = Array.from({ length: 48 }, (_, idx) => `Line ${idx + 1}`);
    const seedPages: PdfPageModel[] = [
      { pageTitle: "Page One", plainParagraphs: longParas, tableRows: [], bodyHtml: "", strokes: [] },
      {
        pageTitle: "Page Two",
        plainParagraphs: ["Second page text"],
        tableRows: [],
        bodyHtml: "",
        strokes: [{ tool: "freetext", points: [{ x: 100, y: 120 }], freeText: "P2 Note", labelText: "P2 Note" }]
      }
    ];
    const basePdf = serializePagesSubsetToPdf14Bytes(seedPages, 0, "", false);
    const baseText = new TextDecoder("latin1").decode(basePdf);
    expect(Array.from(baseText.matchAll(/\/Type \/Page\b/g))).toHaveLength(2);

    const firstUpdate: PdfPageModel[] = [
      seedPages[0],
      {
        ...seedPages[1],
        strokes: [
          ...seedPages[1].strokes,
          { tool: "signature", points: [{ x: 200, y: 260 }], labelText: "ApprovedByCfo" }
        ]
      }
    ];
    const incBytes1 = exportIncrementalAnnotatedPdfBytes(basePdf, firstUpdate, 0, "CONFIDENTIAL", false);
    expect(incBytes1.subarray(0, basePdf.byteLength)).toEqual(basePdf);

    const secondUpdate: PdfPageModel[] = [
      firstUpdate[0],
      {
        ...firstUpdate[1],
        strokes: [
          ...firstUpdate[1].strokes,
          { tool: "stamp", points: [{ x: 240, y: 300 }], labelText: "FINAL_SEAL" }
        ]
      }
    ];
    const incBytes2 = exportIncrementalAnnotatedPdfBytes(incBytes1, secondUpdate, 90, "CONFIDENTIAL", false);
    expect(incBytes2.subarray(0, incBytes1.byteLength)).toEqual(incBytes1);

    const reimported = await extractRealPdfPagesFromBinary(incBytes2, "contract.pdf");
    expect(reimported).toHaveLength(2);
    expect(reimported[1].strokes?.some((st) => st.labelText === "ApprovedByCfo")).toBe(true);
    expect(reimported[1].strokes?.some((st) => st.labelText === "FINAL_SEAL")).toBe(true);
    expect(reimported[0].rotationDeg).toBe(90);

    setPdfAnnotationsHidden(true);
    setPdfAnnotationsHidden(false);
    expect(applyCommandToPdfZoom(100, "Start_NextPage")).toBe(100);
  });

  it("resolves non-blocking promptAsyncModal and confirmAsyncModal via button clicks and keyboard shortcuts", async () => {
    const domEnv = installMinimalAsyncModalDom();
    try {
      const promptPromise = promptAsyncModal("Enter section title", "Chapter 1", "Rename");
      const dialogEl = domEnv.body.findDescendant((el) => el.getAttribute("role") === "dialog");
      expect(dialogEl).not.toBeNull();
      const inputEl = domEnv.body.findDescendant((el) => el.dataset.asyncModalInput === "1");
      expect(inputEl?.value).toBe("Chapter 1");
      if (inputEl) inputEl.value = "Updated Chapter";
      domEnv.body.findDescendant((el) => el.dataset.asyncModalAction === "confirm")?.click();
      expect(await promptPromise).toBe("Updated Chapter");

      const confirmPromise = confirmAsyncModal("Proceed with model analysis?");
      domEnv.dispatchKey("Escape");
      expect(await confirmPromise).toBe(false);

      const confirmEnterPromise = confirmAsyncModal("Confirm submit?");
      domEnv.dispatchKey("Enter");
      expect(await confirmEnterPromise).toBe(true);
    } finally {
      domEnv.restore();
    }
  });
});
