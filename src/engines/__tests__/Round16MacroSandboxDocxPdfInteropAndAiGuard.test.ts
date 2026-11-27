import * as ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as editorMainWiring from "../../docspace/editorMainWiring";
import * as editorGuards from "../../docspace/editorWatermarkAndGuards";
import * as portalGov from "../../docspace/portalGovernanceViews";
import {
  canMutateDocumentWithEmbeddedAi,
  guardAndPrepareAiDomWrite,
  isEmbeddedAiAllowedInCurrentSession,
  isModelBackedControlId,
  registerAiEditorWriteHooks,
  setEmbeddedAiGuestSessionOverride
} from "../../ai/ModelBackedControls";
import { renderRibbon } from "../../components/Ribbon";
import { cleanupTransientEditorOverlaysAndState, escapeMacroParagraphHtml } from "../../main";
import {
  canExecuteOrRecordMacroInActiveSession,
  executeMacroScriptInSandbox,
  executeMacroScriptInWorkerSandbox,
  expandSpreadsheetRangeCoords,
  toggleMacroRecording,
  type MacroExecutionHost
} from "../MacroDrawer";
import {
  buildPdfAnnotationsMarkdownReport,
  cloneExtractedPdfStrokeRecord,
  convertExtractedPagesToModels,
  exportIncrementalAnnotatedPdfBytes,
  getLastTriggeredPdfExportRecord,
  serializePagesSubsetToPdf14Bytes,
  serializePdfPageStrokesOps,
  type PdfPageModel,
  type PdfStrokeRecord
} from "../PdfAdvancedToolsEngine";
import {
  addFormFieldToPdfPage,
  getPdfContextRuntimeSnapshot,
  importPdfAnnotationsFromPayload,
  importPdfFormDataFromPayload,
  resetPdfContextEngineRuntime,
  tryHandlePdfContextTabCommand,
  type PdfContextEngineHost
} from "../PdfContextTabsEngine";
import {
  capturePdfTabSnapshot,
  isPointHittingPdfStroke,
  loadExtractedPdfPagesIntoStore
} from "../PdfReaderCanvas";
import {
  extractRealPdfPagesFromBinary,
  type ExtractedPdfPageData,
  type ExtractedPdfStrokeData
} from "../WoContentRecognizeAndPdfStream";
import { handleWriterOleDownloadClick } from "../WoWriterCanvas";
import {
  insertWriterEndnoteAtSelection,
  insertWriterFootnoteAtSelection,
  renumberAllNotesInPage
} from "../WriterFootnotesEngine";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";
import { exportWriterDocToDocxBytes } from "../docx/DocxBlockExporter";
import { importDocxBytesToWriterDoc } from "../docx/DocxBlockImporter";
import { sanitizeImportedDocxHref } from "../docx/DocxInlineImporter";
import { buildStylesXml, encodeBytesToBase64 } from "../docx/DocxStylesAndNumberingCodec";

const OWNED_SOURCE_FILES: ReadonlyArray<string> = [
  "src/engines/MacroDrawer.ts",
  "src/main.ts",
  "src/components/Ribbon.ts",
  "src/engines/WoWriterCanvas.ts",
  "src/engines/WriterFootnotesEngine.ts",
  "src/engines/docx/DocxBlockExporter.ts",
  "src/engines/docx/DocxInlineExporter.ts",
  "src/engines/docx/DocxStylesAndNumberingCodec.ts",
  "src/engines/docx/DocxInlineImporter.ts",
  "src/engines/docx/DocxBlockImporter.ts",
  "src/engines/PdfAdvancedToolsEngine.ts",
  "src/engines/PdfContextTabsEngine.ts",
  "src/engines/PdfReaderCanvas.ts",
  "src/ai/ModelBackedControls.ts",
  "src/ai/ConvertToTableWithModel.ts",
  "src/ai/ProofreadWithModel.ts",
  "src/ai/TableOfContentsWithModel.ts",
  "src/ai/WriteFormulaWithModel.ts",
  "src/ai/ImageGenerateAndEditWithModel.ts",
  "src/ai/AutoSeparatePageWithModel.ts",
  "src/ai/TableStyleWithModel.ts",
  "src/ai/ContractReviewWithModel.ts",
  "src/ai/EquationRecognitionWithModel.ts",
  "src/ai/AudioAndBidWithModel.ts",
  "src/ai/SelectWithModel.ts",
  "src/engines/__tests__/Round16MacroSandboxDocxPdfInteropAndAiGuard.test.ts"
];

const AI_PANEL_FILES: ReadonlyArray<string> = [
  "src/ai/ConvertToTableWithModel.ts",
  "src/ai/ProofreadWithModel.ts",
  "src/ai/TableOfContentsWithModel.ts",
  "src/ai/WriteFormulaWithModel.ts",
  "src/ai/ImageGenerateAndEditWithModel.ts",
  "src/ai/AutoSeparatePageWithModel.ts",
  "src/ai/TableStyleWithModel.ts",
  "src/ai/ContractReviewWithModel.ts",
  "src/ai/EquationRecognitionWithModel.ts",
  "src/ai/AudioAndBidWithModel.ts"
];

async function readRepoFileUtf8(relFilePath: string): Promise<string> {
  const fsSpecifier = "node:fs";
  const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as {
    readFileSync: (fileUrl: URL, encoding: string) => string;
  };
  return fsMod.readFileSync(new URL(`../../../${relFilePath}`, import.meta.url), "utf8");
}

function isTrivialCodeLine(trimmed: string): boolean {
  return (
    !trimmed ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*") ||
    trimmed === "{" ||
    trimmed === "}" ||
    trimmed === "};" ||
    trimmed === "});" ||
    trimmed === "},"
  );
}

function countEffectiveBodyLines(lines: readonly string[], startLine: number, endLine: number): number {
  let effectiveCount = 0;
  for (let i = startLine; i <= endLine; i += 1) {
    if (!isTrivialCodeLine(lines[i]?.trim() ?? "")) {
      effectiveCount += 1;
    }
  }
  return effectiveCount;
}

function isFunctionLikeBodyNode(node: ts.Node): node is ts.FunctionLikeDeclarationBase {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node)
  );
}

async function scanSingleFileAstViolations(relFilePath: string): Promise<string[]> {
  const sourceText = await readRepoFileUtf8(relFilePath);
  const sourceFile = ts.createSourceFile(relFilePath, sourceText, ts.ScriptTarget.Latest, true);
  const lines = sourceText.split(/\r?\n/);
  const issues: string[] = [];
  const visitNode = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      const lineIdx = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line;
      issues.push(`${relFilePath}:${lineIdx + 1} unexpected any`);
    }
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      const lineIdx = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line;
      issues.push(`${relFilePath}:${lineIdx + 1} empty catch`);
    }
    if (isFunctionLikeBodyNode(node) && node.body) {
      const startLine = sourceFile.getLineAndCharacterOfPosition(node.body.getStart()).line;
      const endLine = sourceFile.getLineAndCharacterOfPosition(node.body.getEnd()).line;
      const effectiveLines = countEffectiveBodyLines(lines, startLine, endLine);
      if (effectiveLines > 40) {
        issues.push(`${relFilePath}:${startLine + 1}-${endLine + 1} exceeds 40 lines (${effectiveLines})`);
      }
    }
    ts.forEachChild(node, visitNode);
  };
  visitNode(sourceFile);
  return issues;
}

function createSamplePdfPage(titleText: string, strokes: PdfStrokeRecord[] = []): PdfPageModel {
  return {
    pageTitle: titleText,
    bodyHtml: `<p>${titleText}</p>`,
    plainParagraphs: [titleText],
    tableRows: [],
    strokes
  };
}

function createTrackingMacroHost(canEditSession = true): {
  host: MacroExecutionHost;
  paragraphs: string[];
  cells: Map<string, string>;
  slides: string[];
  undoCalls: number[];
  dirtyCalls: number[];
} {
  const paragraphs: string[] = [];
  const cells = new Map<string, string>();
  const slides: string[] = [];
  const undoCalls: number[] = [];
  const dirtyCalls: number[] = [];
  let seqCounter = 0;
  const host: MacroExecutionHost = {
    canMutateDocument: () => canEditSession,
    onBeforeMacroMutate: () => { seqCounter += 1; undoCalls.push(seqCounter); },
    onAfterMacroMutate: () => { seqCounter += 1; dirtyCalls.push(seqCounter); },
    onExecuteWriterCmd: () => undefined,
    onInsertWriterParagraph: (text) => { paragraphs.push(escapeMacroParagraphHtml(text)); },
    onInsertWriterTable: () => undefined,
    getWriterParagraphCount: () => paragraphs.length,
    onSetSpreadsheetCell: (coord, val) => { cells.set(coord, val); },
    onAddPresentationSlide: (headline) => {
      slides.push(headline);
      return slides.length;
    },
    getPresentationSlideCount: () => slides.length
  };
  return { host, paragraphs, cells, slides, undoCalls, dirtyCalls };
}

function createMockPdfHost(pages: PdfPageModel[], watermark = ""): {
  host: PdfContextEngineHost;
  refreshCount: { count: number };
} {
  const refreshCount = { count: 0 };
  const host: PdfContextEngineHost = {
    pagesStore: pages,
    getActivePageIdx: () => 0,
    setActivePageIdx: () => undefined,
    getRotationDeg: () => 0,
    getWatermarkText: () => watermark,
    getCurrentTool: () => "hand",
    setCurrentTool: () => undefined,
    notifyContextTabs: () => undefined,
    notifyBeforeMutate: () => undefined,
    notifyMutate: () => undefined,
    refreshCanvas: () => { refreshCount.count += 1; }
  };
  return { host, refreshCount };
}

function buildSampleAiRibbonShell(): Parameters<typeof renderRibbon>[0] {
  return {
    component: "writer",
    quickAccessToolbar: [],
    ribbonTabs: [{
      id: "References",
      title: "References",
      rawTitle: "References",
      isContextual: false,
      groups: [{
        id: "g1",
        xmlTag: "group",
        title: "TOC",
        rawTitle: "TOC",
        iconUrl: "",
        controls: [{
          id: "AITableOfContents",
          xmlTag: "button",
          label: "AI TOC",
          rawLabel: "AI TOC",
          iconUrl: "",
          size: "large" as const,
          hasPopup: false
        }]
      }]
    }]
  } as unknown as Parameters<typeof renderRibbon>[0];
}

function installInlineMacroWorkerGlobals(): void {
  let capturedBlobCode = "";
  const NativeBlob = globalThis.Blob;
  class RecordingBlobMock extends NativeBlob {
    public constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
      super(parts, options);
      capturedBlobCode = (parts ?? []).map(String).join("");
    }
  }
  class InlineEvalWorkerMock {
    public onmessage: ((ev: MessageEvent) => void) | null = null;
    public onerror: ((ev: ErrorEvent) => void) | null = null;
    public terminate(): void {}
    public postMessage(payload: unknown): void {
      const workerSelf: Record<string, unknown> = {
        fetch: () => "leak",
        XMLHttpRequest: function Xhr() {},
        WebSocket: function Ws() {},
        importScripts: () => "leak",
        postMessage: (reply: unknown) => { this.onmessage?.({ data: reply } as MessageEvent); }
      };
      const runner = new Function("self", capturedBlobCode);
      runner(workerSelf);
      const handler = workerSelf.onmessage as (ev: { data: unknown }) => void;
      handler({ data: payload });
    }
  }
  vi.stubGlobal("Blob", RecordingBlobMock);
  vi.stubGlobal("Worker", InlineEvalWorkerMock);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  toggleMacroRecording(false);
  setEmbeddedAiGuestSessionOverride(null);
  registerAiEditorWriteHooks(null);
  resetPdfContextEngineRuntime();
});

describe("Round 16 Worker 2B-1 AST & Dark Theme Quality Gate", () => {
  it("enforces <= 40 effective lines per function, zero any, and zero empty catch across owned files", async () => {
    const issueBatches = await Promise.all(OWNED_SOURCE_FILES.map((relPath) => scanSingleFileAstViolations(relPath)));
    expect(issueBatches.flat()).toEqual([]);
  });

  it("replaces hardcoded white background on #wo-ai-proofread-panel with CSS theme variables", async () => {
    for (const relFile of AI_PANEL_FILES) {
      const content = await readRepoFileUtf8(relFile);
      expect(content).toContain("var(--surface-bg, #ffffff)");
      expect(content).toContain("var(--text-primary, #1f2329)");
      expect(content).not.toContain("background:#fff;border:1px solid #cbd5e1;");
    }
  });
});

describe("R16-15a JSA Macro Worker Timeout", () => {
  it("terminates runaway infinite loops in Worker sandbox upon hard timeout", async () => {
    let terminatedCount = 0;
    class HangingWorkerMock {
      public onmessage: ((ev: MessageEvent) => void) | null = null;
      public onerror: ((ev: ErrorEvent) => void) | null = null;
      public postMessage(): void {}
      public terminate(): void { terminatedCount += 1; }
    }
    vi.stubGlobal("Worker", HangingWorkerMock);
    const tracker = createTrackingMacroHost(true);
    const output = await executeMacroScriptInWorkerSandbox("while(true){}", tracker.host, 30);
    expect(terminatedCount).toBe(1);
    expect(output).toContain("30ms");
    expect(tracker.undoCalls).toHaveLength(0);
  });
});

describe("R16-15b JSA Macro Worker Isolation, Ops Replay & Permission", () => {
  it("evaluates Worker blob script with network/DOM globals blocked and replays structured ops", async () => {
    installInlineMacroWorkerGlobals();
    const tracker = createTrackingMacroHost(true);
    const script = [
      `Console.log(typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof importScripts, typeof window, typeof localStorage);`,
      `Application.ActiveDocument.InsertParagraph("<img src=x onerror=alert(1)>");`,
      `Application.ActiveSheet.Range("A1:C3").Value = "42";`,
      `const sl = Application.ActivePresentation.Slides.Add();`,
      `sl.Title = "Synced Deck";`,
      `Console.log("slides=" + Application.ActivePresentation.Slides.Count);`
    ].join("\n");
    const logText = await executeMacroScriptInWorkerSandbox(script, tracker.host, 500);
    expect(logText).toContain("undefined undefined undefined undefined undefined undefined");
    expect(logText).toContain("slides=1");
    expect(tracker.paragraphs[0]).toBe("&lt;img src=x onerror=alert(1)&gt;");
    expect(tracker.cells.size).toBe(9);
    expect(tracker.cells.get("A1")).toBe("42");
    expect(tracker.cells.get("C3")).toBe("42");
    expect(tracker.slides).toEqual(["Synced Deck"]);
    expect(tracker.undoCalls[0]).toBeLessThan(tracker.dirtyCalls[0]);
  });

  it("blocks macro recording and fallback execution when granular role is not full_edit", () => {
    expect(expandSpreadsheetRangeCoords("B2:D3")).toEqual(["B2", "C2", "D2", "B3", "C3", "D3"]);
    vi.spyOn(editorGuards, "getActiveEditorGranularRole").mockReturnValue("comment_only");
    expect(canExecuteOrRecordMacroInActiveSession()).toBe(false);
    expect(toggleMacroRecording(true)).toBe(false);
    const tracker = createTrackingMacroHost(true);
    const deniedLog = executeMacroScriptInSandbox(`Application.ActiveDocument.InsertParagraph("blocked");`, tracker.host);
    expect(tracker.paragraphs).toHaveLength(0);
    expect(deniedLog.length).toBeGreaterThan(0);
  });
});

describe("R16-16 Docx XML Namespaces & Unique docPr Ids", () => {
  it("declares wp/v/o namespaces on document.xml, assigns unique docPr ids, and escapes styles.xml", async () => {
    const htmlInput = [
      `<div data-wo-textbox="1">Box One</div>`,
      `<div data-wo-textbox="1">Box Two</div>`,
      `<div data-wo-shape="rect">Shape One</div>`
    ].join("");
    const docxBytes = exportWriterDocToDocxBytes(htmlInput);
    const entries = await decodeZipArchive(docxBytes);
    const docXml = new TextDecoder().decode(entries.get("word/document.xml") ?? new Uint8Array());
    expect(docXml).toContain(`xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"`);
    expect(docXml).toContain(`xmlns:v="urn:schemas-microsoft-com:vml"`);
    expect(docXml).toContain(`xmlns:o="urn:schemas-microsoft-com:office:office"`);
    const idMatches = Array.from(docXml.matchAll(/<wp:docPr\s+id="(\d+)"/g)).map((match) => Number(match[1]));
    expect(idMatches.length).toBeGreaterThanOrEqual(3);
    expect(new Set(idMatches).size).toBe(idMatches.length);
    expect(buildStylesXml()).toContain("<w:styles");
  });
});

describe("R16-17 Docx Hyperlink Sanitizer & Controlled OLE", () => {
  it("blocks javascript/data/vbscript hrefs and preserves OLE bytes via controlled download button", async () => {
    expect(sanitizeImportedDocxHref("  JaVa\tScRiPt:alert(1) ")).toBe("#");
    expect(sanitizeImportedDocxHref("data:text/html,<script>alert(1)</script>")).toBe("#");
    expect(sanitizeImportedDocxHref("vbscript:msgbox(1)")).toBe("#");
    expect(sanitizeImportedDocxHref("https://example.com/doc?a=1")).toBe("https://example.com/doc?a=1");
    expect(sanitizeImportedDocxHref("mailto:sec@example.com")).toBe("mailto:sec@example.com");
    expect(sanitizeImportedDocxHref("#section-2")).toBe("#section-2");

    const rawOleBytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xaa, 0xbb, 0xcc, 0xdd]);
    const oleBase64 = encodeBytesToBase64(rawOleBytes);
    const oleHtml = `<p><span data-wo-ole-object="1" data-wo-prog-id="Excel.Sheet.12" data-file-name="budget.xlsx" data-wo-embed-base64="${oleBase64}">budget.xlsx</span></p>`;
    const firstDocx = exportWriterDocToDocxBytes(oleHtml);
    const importedDoc = await importDocxBytesToWriterDoc(firstDocx);
    expect(importedDoc.html).toContain(`data-wo-embed-base64="${oleBase64}"`);
    expect(importedDoc.html).toContain(`data-wo-ole-download="1"`);
    expect(importedDoc.html).not.toContain("<a ");
    expect(importedDoc.html).not.toMatch(/\sdownload=/);

    const secondDocx = exportWriterDocToDocxBytes(importedDoc.html);
    const secondZip = await decodeZipArchive(secondDocx);
    const savedEmbed = Array.from(secondZip.entries()).find(([entryName]) => entryName.startsWith("word/embeddings/"));
    expect(Array.from(savedEmbed?.[1] ?? [])).toEqual(Array.from(rawOleBytes));
  });

  it("intercepts controlled OLE download click when active session forbids downloading", () => {
    if (typeof document === "undefined") return;
    const pageEl = document.createElement("div");
    pageEl.innerHTML = `<span data-wo-ole-object="1" data-file-name="secret.bin" data-wo-embed-base64="QUJD"><button type="button" data-wo-ole-download="1">Download</button></span>`;
    const btnEl = pageEl.querySelector("button")!;
    vi.spyOn(editorGuards, "canActiveEditorDownload").mockReturnValue(false);
    let prevented = false;
    const handled = handleWriterOleDownloadClick(pageEl, {
      target: btnEl,
      preventDefault: () => { prevented = true; },
      stopPropagation: () => undefined
    });
    expect(handled).toBe(true);
    expect(prevented).toBe(true);
  });
});

describe("R16-18a Writer Footnote Sync", () => {
  it("syncs bottom-edited footnote/endnote items on renumbering and exports updated footnote XML", async () => {
    if (typeof document === "undefined") return;
    const pageEl = document.createElement("article");
    pageEl.innerHTML = `<p>Alpha</p><p>Beta</p>`;
    document.body.appendChild(pageEl);
    insertWriterFootnoteAtSelection(pageEl, "Original FN");
    insertWriterEndnoteAtSelection(pageEl, "Original EN");
    const fnBody = pageEl.querySelector<HTMLElement>(".wo-footnote-item span[contenteditable='true']")!;
    const enBody = pageEl.querySelector<HTMLElement>(".wo-endnote-item span[contenteditable='true']")!;
    fnBody.textContent = "Edited Bottom Footnote";
    enBody.textContent = "Edited Bottom Endnote";

    renumberAllNotesInPage(pageEl);
    const fnSup = pageEl.querySelector("sup[data-wo-footnote-ref]")!;
    const enSup = pageEl.querySelector("sup[data-wo-endnote-ref]")!;
    expect(fnSup.getAttribute("data-wo-footnote-text")).toBe("Edited Bottom Footnote");
    expect(enSup.getAttribute("data-wo-endnote-text")).toBe("Edited Bottom Endnote");

    fnBody.textContent = "Direct Exported Footnote";
    const exportedBytes = exportWriterDocToDocxBytes(pageEl.innerHTML);
    const zipMap = await decodeZipArchive(exportedBytes);
    const fnXml = new TextDecoder().decode(zipMap.get("word/footnotes.xml") ?? new Uint8Array());
    expect(fnXml).toContain("Direct Exported Footnote");
    pageEl.remove();
  });
});

describe("R16-18b Docx Multilevel & Continuing Numbering", () => {
  it("indents nested ilvl > 0 list items and continues ol start across interrupting paragraphs", async () => {
    const encoder = new TextEncoder();
    const docXml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr></w:pPr><w:r><w:t>Step 1</w:t></w:r></w:p>
          <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="7"/></w:numPr></w:pPr><w:r><w:t>Sub 1.1</w:t></w:r></w:p>
          <w:p><w:r><w:t>Interrupting Paragraph</w:t></w:r></w:p>
          <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr></w:pPr><w:r><w:t>Step 2</w:t></w:r></w:p>
        </w:body>
      </w:document>`;
    const numXml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
        <w:num w:numId="7"><w:abstractNumId w:val="0"/></w:num>
      </w:numbering>`;
    const customDocx = encodeZipStoreArchive([
      { fileName: "word/document.xml", content: encoder.encode(docXml) },
      { fileName: "word/numbering.xml", content: encoder.encode(numXml) }
    ]);
    const imported = await importDocxBytesToWriterDoc(customDocx);
    expect(imported.html).toContain("margin-left:21pt");
    expect(imported.html).toContain(`start="2"`);
  });
});

describe("R16-25 PDF Incremental Save External Visibility & Highlight/Underline Geometry", () => {
  it("appends updated /Page dictionary with /ExtGState ca 0.4 and /Rotate while keeping byte prefix", async () => {
    const basePage = createSamplePdfPage("Contract Body");
    const origBytes = serializePagesSubsetToPdf14Bytes([basePage], 0, "");
    const annotatedPage = createSamplePdfPage("Contract Body", [
      { tool: "highlight", colorHex: "#fde047", points: [{ x: 80, y: 200 }, { x: 260, y: 200 }] },
      { tool: "underline", colorHex: "#ef4444", points: [{ x: 80, y: 200 }, { x: 260, y: 200 }] },
      { tool: "strikeout", colorHex: "#ef4444", points: [{ x: 80, y: 200 }, { x: 260, y: 200 }] }
    ]);
    const incBytes = exportIncrementalAnnotatedPdfBytes(origBytes, [annotatedPage], 90, "CONFIDENTIAL");
    expect(Array.from(incBytes.subarray(0, origBytes.byteLength))).toEqual(Array.from(origBytes));
    const tailText = new TextDecoder("latin1").decode(incBytes.subarray(origBytes.byteLength));
    expect(tailText).toContain("/Type /Page");
    expect(tailText).toContain("/Rotate 90");
    expect(tailText).toContain("/ExtGState");
    expect(tailText).toContain("/ca 0.4");

    const opsText = serializePdfPageStrokesOps(annotatedPage.strokes, new Set<string>());
    const lines = opsText.split("\n");
    const underlineLine = lines.find((lineItem) => lineItem.endsWith(" l S")) ?? "";
    expect(opsText.indexOf("/GS1 gs")).toBeLessThan(opsText.indexOf(underlineLine));
    const parsedPages = await extractRealPdfPagesFromBinary(incBytes, "contract.pdf");
    expect(parsedPages).toHaveLength(1);
    expect(parsedPages[0].rotationDeg).toBe(90);
    expect(parsedPages[0].watermarkText).toBe("CONFIDENTIAL");
  });
});

describe("R16-26 PDF Download Bypasses & Granular Role Guards", () => {
  it("blocks compress, screengrab, and merge exports when download is forbidden and guards non-full_edit", () => {
    const pages = [createSamplePdfPage("Page 1"), createSamplePdfPage("Page 2")];
    const { host } = createMockPdfHost(pages, "");
    const beforeExport = getLastTriggeredPdfExportRecord();
    vi.spyOn(editorGuards, "canActiveEditorDownload").mockReturnValue(false);
    expect(tryHandlePdfContextTabCommand(host, "startfunc_pdfzz_compress", "StartFunc_Pdfzz_Compress", "Compress")).toBe(true);
    expect(tryHandlePdfContextTabCommand(host, "scrngrab", "ScrnGrab", "ScreenGrab")).toBe(true);
    expect(tryHandlePdfContextTabCommand(host, "pdfstartmerge", "PDFStartMerge", "Merge", "export")).toBe(true);
    expect(getLastTriggeredPdfExportRecord()).toBe(beforeExport);

    vi.spyOn(editorGuards, "getActiveEditorGranularRole").mockReturnValue("fill_forms_only");
    expect(tryHandlePdfContextTabCommand(host, "insertheaderfooter", "InsertHeaderFooter", "Header", "Secret")).toBe(true);
    expect(tryHandlePdfContextTabCommand(host, "pdfbackground", "PdfBackground", "Background", "#fefce8")).toBe(true);
    expect(pages[0].bodyHtml).toBe("<p>Page 1</p>");
  });
});

describe("R16-27a PDF Horizontal Stroke Hit-Box & Metadata Roundtrip", () => {
  it("aligns horizontal hit-box for highlight/underline/strikeout and preserves extended stroke metadata", () => {
    const horizontalHighlight: PdfStrokeRecord = {
      tool: "highlight",
      colorHex: "#fde047",
      points: [{ x: 100, y: 300 }, { x: 300, y: 420 }]
    };
    expect(isPointHittingPdfStroke(horizontalHighlight, { x: 200, y: 300 })).toBe(true);
    expect(isPointHittingPdfStroke(horizontalHighlight, { x: 200, y: 415 })).toBe(false);

    const extractedStroke = {
      tool: "freetext" as const,
      colorHex: "#0f766e",
      points: [{ x: 50, y: 80 }, { x: 180, y: 110 }],
      freeText: "Dept: R&D",
      subVariant: "form_field",
      formFieldKey: "Dept",
      formFieldValue: "R&D",
      linkUrl: "https://example.org",
      imageDataUrl: "data:image/png;base64,QUJD"
    } as unknown as ExtractedPdfStrokeData;
    const cloned = cloneExtractedPdfStrokeRecord(extractedStroke) as PdfStrokeRecord & Record<string, unknown>;
    expect(cloned.formFieldKey).toBe("Dept");
    expect(cloned.linkUrl).toBe("https://example.org");
    expect(cloned.imageDataUrl).toBe("data:image/png;base64,QUJD");

    const extractedPage: ExtractedPdfPageData = {
      pageNumber: 1,
      title: "Form Page",
      paragraphs: ["Body"],
      tableRows: [],
      strokes: [extractedStroke]
    };
    const models = convertExtractedPagesToModels([extractedPage]);
    expect((models[0].strokes[0] as PdfStrokeRecord & Record<string, unknown>).formFieldValue).toBe("R&D");
    loadExtractedPdfPagesIntoStore([extractedPage]);
    const snapPages = JSON.parse(capturePdfTabSnapshot().pagesJson) as Array<{ strokes: Array<Record<string, unknown>> }>;
    expect(snapPages[0].strokes[0].subVariant).toBe("form_field");
  });
});

describe("R16-27b PDF Whole-Book Form Data & Dual-Endpoint Markdown", () => {
  it("updates form fields across all pages and roundtrips dual-endpoint Markdown annotations", () => {
    const page1 = createSamplePdfPage("P1");
    const page2 = createSamplePdfPage("P2");
    addFormFieldToPdfPage(page1, "Company", "Old1", 40, 80);
    addFormFieldToPdfPage(page2, "Company", "Old2", 40, 120);
    const pages = [page1, page2];
    const updatedCount = importPdfFormDataFromPayload(pages, 0, JSON.stringify({ Company: "NewCorp" }));
    expect(updatedCount).toBe(2);
    expect((page1.strokes[0] as PdfStrokeRecord & Record<string, unknown>).formFieldValue).toBe("NewCorp");
    expect((page2.strokes[0] as PdfStrokeRecord & Record<string, unknown>).formFieldValue).toBe("NewCorp");

    const sourceAnnotPages = [createSamplePdfPage("P1", [
      { tool: "underline", colorHex: "#ef4444", points: [{ x: 60, y: 120 }, { x: 240, y: 120 }] },
      { tool: "stamp", colorHex: "#2563eb", points: [{ x: 90, y: 220 }, { x: 180, y: 260 }], labelText: "APPROVED" }
    ])];
    const mdReport = buildPdfAnnotationsMarkdownReport(sourceAnnotPages);
    expect(mdReport).toContain("-> (240, 120)");
    const targetPages = [createSamplePdfPage("P1")];
    const importedCount = importPdfAnnotationsFromPayload(targetPages, 0, mdReport);
    expect(importedCount).toBe(2);
    expect(targetPages[0].strokes[0].tool).toBe("underline");
    expect(targetPages[0].strokes[0].points[1]).toEqual({ x: 240, y: 120 });
    expect(targetPages[0].strokes[1].tool).toBe("stamp");
  });
});

describe("R16-28 Ribbon AI Governance Visibility & Guest Guard", () => {
  it("keeps AI controls visible offline and hides/blocks when portal disables AI or guest", () => {
    expect(isModelBackedControlId("AITableOfContents")).toBe(true);
    expect(isEmbeddedAiAllowedInCurrentSession()).toBe(true);
    vi.spyOn(editorMainWiring, "hasActiveDocSpaceEditorSession").mockReturnValue(true);
    vi.spyOn(portalGov, "getCachedPortalGovernanceFlags").mockReturnValue({
      allowExternalShare: true,
      allowMemberInvitations: true,
      aiServicesEnabled: false,
      limitDevtoolsToAdmins: false
    });
    expect(isEmbeddedAiAllowedInCurrentSession()).toBe(false);
    if (typeof document !== "undefined") {
      const ribbonEl = renderRibbon(
        buildSampleAiRibbonShell(),
        "References",
        { onSelectRibbonTab: () => undefined, onExecuteCommand: () => undefined, onExecuteFileAction: () => undefined },
        [],
        "writer"
      );
      expect(ribbonEl.textContent ?? "").not.toContain("AI TOC");
    }
    vi.spyOn(portalGov, "getCachedPortalGovernanceFlags").mockReturnValue({
      allowExternalShare: true,
      allowMemberInvitations: true,
      aiServicesEnabled: true,
      limitDevtoolsToAdmins: false
    });
    setEmbeddedAiGuestSessionOverride(true);
    expect(isEmbeddedAiAllowedInCurrentSession()).toBe(false);
    setEmbeddedAiGuestSessionOverride(false);
    expect(isEmbeddedAiAllowedInCurrentSession()).toBe(true);
  });
});

describe("R16-28 AI Write Role Guard, Undo Snapshot & Transient Overlay Cleanup", () => {
  it("blocks non-full_edit AI writes and pushes undo snapshot before mutating DOM", () => {
    let undoSnapshots = 0;
    registerAiEditorWriteHooks({ beforeWrite: () => { undoSnapshots += 1; } });
    vi.spyOn(editorGuards, "getActiveEditorGranularRole").mockReturnValue("comment_only");
    expect(canMutateDocumentWithEmbeddedAi()).toBe(false);
    expect(guardAndPrepareAiDomWrite()).toBe(false);
    expect(undoSnapshots).toBe(0);
    vi.spyOn(editorGuards, "getActiveEditorGranularRole").mockReturnValue("full_edit");
    vi.spyOn(editorGuards, "isActiveEditorReadOnly").mockReturnValue(false);
    expect(guardAndPrepareAiDomWrite()).toBe(true);
    expect(undoSnapshots).toBe(1);
  });

  it("cleans up transient AI and PDF floating overlays upon leaving document session", () => {
    if (typeof document === "undefined") return;
    const overlayIds = [
      "wo-ai-proofread-panel",
      "wo-pdf-hyperlink-modal",
      "wo-pdf-measure-panel",
      "wo-pdf-slideshow-overlay"
    ];
    for (const domId of overlayIds) {
      const divEl = document.createElement("div");
      divEl.id = domId;
      document.body.appendChild(divEl);
    }
    const minimalState = {
      isMacroDrawerOpen: true,
      isAiAssistantOpen: true,
      isCellHistoryOpen: true,
      activeContextualTabIds: new Set(["CT_TableTools"])
    } as unknown as Parameters<typeof cleanupTransientEditorOverlaysAndState>[0];
    cleanupTransientEditorOverlaysAndState(minimalState);
    for (const domId of overlayIds) {
      expect(document.getElementById(domId)).toBeNull();
    }
    expect(getPdfContextRuntimeSnapshot().activeAnnotSubVariant).toBe("none");
  });
});
