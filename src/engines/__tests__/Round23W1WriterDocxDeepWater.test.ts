import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import { buildSearchRegex, type WriterFindOptions } from "../FindReplaceQueryEngine";
import {
  parseLatexToOmmlAst,
  parseOmmlXmlToAst,
  serializeOmmlAstToLatex,
  serializeOmmlAstToXml
} from "../WoOmmlAtomEngine";
import { buildInteractiveOmathNodeHtml } from "../WoOmathEquationEngine";
import { applyCommandToWriterPage, renderWoWriterCanvas, setWriterViewMode } from "../WoWriterCanvas";
import {
  evaluateWriterFieldCode,
  refreshAllFieldsInPage,
  toggleAllFieldsCodeDisplay
} from "../WriterAutoCorrectAndFields";
import {
  buildCaptionHtml,
  buildCrossReferenceHtml,
  refreshCrossReferencesInDom
} from "../WriterCaptionAndCrossReferenceEngine";
import { dispatchGovAndStampCommands } from "../WriterDeepParityGovDispatch";
import { dispatchLayoutAndMicroTypoCommands } from "../WriterDeepParityLayoutDispatch";
import { dispatchSecurityAndInspectionCommands } from "../WriterDeepParitySecurityDispatch";
import { dispatchTableMathAndMacroCommands } from "../WriterDeepParityTableAndMathDispatch";
import { buildWriterFindReplacePanel } from "../WriterFindReplaceEngine";
import { normalizeMsoClipboardHtml } from "../WriterMsoHtmlNormalizer";
import { installWriterTestDom, WriterLiteNode } from "./helpers/WriterTestDomHarness";
import {
  applyWriterTrackedEdit,
  buildWriterReviewCards,
  forceEnableWriterTrackChanges,
  syncWriterReviewAndDocMapPanes
} from "../WriterReviewAndOutlineEngine";
import { openTableOfFiguresDialog } from "../WriterThesaurusAndSectionFeatures";
import { sanitizePastedHtml, tryOverlayHtmlTableIntoActiveCell } from "../WriterTypoPageView";
import { buildWrapPolygonXml } from "../WriterWrapPolygonEngine";
import { extractTypoFlowFromPage } from "../typo/TypoDomModelExtractor";
import { renderTypoPage, type TypoPageDecorations } from "../typo/TypoPageRenderer";
import { paginateTypoFlow } from "../typo/TypoPaginator";
import { exportTypoPagesToVectorPdfBytes } from "../typo/TypoVectorPdfExporter";
import { NORMAL_ENV } from "../typo/__tests__/fixtures";

beforeEach(() => {
  installWriterTestDom((keyName, val) => vi.stubGlobal(keyName, val));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function buildBaseDeco(overrides: Partial<TypoPageDecorations> = {}): TypoPageDecorations {
  return {
    headerText: "",
    footerTemplate: "",
    headerBottomRule: false,
    watermarkText: "",
    showCropMarks: false,
    isFirstPageDifferent: false,
    isOddEvenDifferent: false,
    ...overrides
  };
}

function makeFindOpts(overrides: Partial<WriterFindOptions>): WriterFindOptions {
  return {
    queryText: "",
    replaceText: "",
    direction: "all",
    isCaseSensitive: false,
    isWholeWord: false,
    isUseWildcards: false,
    isMatchPrefix: false,
    isMatchSuffix: false,
    isMatchHalfFull: false,
    isIgnorePunct: false,
    isIgnoreSpace: false,
    scope: "main",
    findFormat: {},
    replaceFormat: {},
    ...overrides
  };
}

describe("R23-W1-01: OMML XML well-formedness and full-node roundtrip", () => {
  it("emits well-formed </m:sub> and roundtrips sPre, acc, bar, eqArr, func, box, matrix, limLow, oMathPara", async () => {
    const ast = parseLatexToOmmlAst("\\sum_{i=1}^{n} x_{i}^{2}");
    const xml = serializeOmmlAstToXml(ast, true);
    expect(xml).not.toContain("</sub>");
    expect(xml).toContain("</m:sub>");
    expect(xml).toContain("<m:oMathPara");
    expect(xml).toContain("</m:oMathPara>");
    const richOmml =
      `<m:oMath><m:sPre><m:sub><m:r><m:t>2</m:t></m:r></m:sub><m:sup><m:r><m:t>3</m:t></m:r></m:sup><m:e><m:r><m:t>X</m:t></m:r></m:e></m:sPre>` +
      `<m:acc><m:accPr><m:chr m:val="\u0302"/></m:accPr><m:e><m:r><m:t>a</m:t></m:r></m:e></m:acc>` +
      `<m:bar><m:e><m:r><m:t>z</m:t></m:r></m:e></m:bar>` +
      `<m:func><m:fName><m:r><m:t>sin</m:t></m:r></m:fName><m:e><m:r><m:t>x</m:t></m:r></m:e></m:func>` +
      `<m:limLow><m:e><m:r><m:t>min</m:t></m:r></m:e><m:lim><m:r><m:t>x&gt;0</m:t></m:r></m:lim></m:limLow>` +
      `<m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr><m:e><m:m><m:mr><m:e><m:r><m:t>1</m:t></m:r></m:e><m:e><m:r><m:t>2</m:t></m:r></m:e></m:mr></m:m></m:e></m:d></m:oMath>`;
    const latex = serializeOmmlAstToLatex(parseOmmlXmlToAst(richOmml));
    expect(latex).toContain("\\hat{a}");
    expect(latex).toContain("\\overline{z}");
    expect(latex).toContain("\\sin");
    expect(latex).toContain("\\min_{x>0}");
    expect(latex).toContain("\\begin{bmatrix}");
    const paraEqHtml = `<p>${buildInteractiveOmathNodeHtml("E=mc^2", "professional", true)}</p>`;
    const reimported = await importDocxBytesToWriterDoc(exportWriterDocToDocxBytes(paraEqHtml));
    expect(reimported.html).toContain('data-wo-omath-para="1"');
  });
});

describe("R23-W1-02A: Table cantSplit fix and oversized single-row slicing", () => {
  it("keeps adjacent cantSplit rows on one page and slices oversized single-row tables safely", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const rowsHtml = Array.from(
      { length: 10 },
      (_, idx) => `<tr data-wo-cant-split="1"><td style="height:24pt;">Row ${idx + 1}</td></tr>`
    ).join("");
    host.innerHTML = `<table><tbody>${rowsHtml}</tbody></table>`;
    const pages = paginateTypoFlow(extractTypoFlowFromPage(host), NORMAL_ENV);
    expect(pages.length).toBe(1);
    const tallTable = document.createElement("table");
    tallTable.innerHTML = `<tbody><tr><td>Tall single row</td></tr></tbody>`;
    host.replaceChildren(tallTable);
    const tallPages = paginateTypoFlow(
      [{ kind: "opaque", heightTw: 24000, spacingBeforeTw: 0, spacingAfterTw: 0, source: tallTable, tableRows: { rowHeightsTw: [24000], headerRowCount: 0, cantSplitRows: [false] } }],
      NORMAL_ENV
    );
    expect(tallPages.length).toBeGreaterThan(1);
    const renderedFirst = renderTypoPage(tallPages[0]!, tallPages.length, NORMAL_ENV, buildBaseDeco());
    expect(renderedFirst.querySelector(".wo-typo-subrow-viewport")).not.toBeNull();
  });
});

describe("R23-W1-02B: Cross-page rowspan clamp and huge repeat header guard", () => {
  it("clamps cross-page rowspan to slice boundary and suppresses huge repeat headers", () => {
    const tableEl = document.createElement("table");
    const bodyRows = Array.from({ length: 20 }, (_, idx) => {
      if (idx === 0) return `<tr><td rowspan="18">Merged</td><td>R1</td></tr>`;
      return `<tr><td>R${idx + 1}</td></tr>`;
    }).join("");
    tableEl.innerHTML = `<thead><tr><th>Huge Header</th><th>Col2</th></tr></thead><tbody>${bodyRows}</tbody>`;
    const rowHeightsTw = [9000, ...Array.from({ length: 20 }, () => 900)];
    const pages = paginateTypoFlow(
      [{ kind: "opaque", heightTw: 27000, spacingBeforeTw: 0, spacingAfterTw: 0, source: tableEl, tableRows: { rowHeightsTw, headerRowCount: 1 } }],
      NORMAL_ENV
    );
    expect(pages.length).toBeGreaterThan(1);
    const page1El = renderTypoPage(pages[0]!, pages.length, NORMAL_ENV, buildBaseDeco());
    const mergedTd = page1El.querySelector("tbody td[rowspan]") as HTMLTableCellElement | null;
    if (mergedTd) expect(mergedTd.rowSpan).toBeLessThan(18);
    const contItem = pages[1]?.items.find((item) => item.kind === "opaque");
    expect(contItem?.kind === "opaque" && contItem.tableSlice?.repeatHeaderCount).toBe(0);
  });
});

describe("R23-W1-03A: Find/Replace ReDoS immunity and Unicode whole-word", () => {
  it("neutralizes nested wildcard quantifiers and matches Unicode whole words", () => {
    const startMs = performance.now();
    const evilRe = buildSearchRegex(makeFindOpts({ queryText: "(a@)@b", isUseWildcards: true }));
    expect(evilRe?.test(`${"a".repeat(60)}c`)).toBe(false);
    expect(performance.now() - startMs).toBeLessThan(80);
    const unicodeWhole = buildSearchRegex(makeFindOpts({ queryText: "café", isWholeWord: true }));
    expect(unicodeWhole?.test("le café noir")).toBe(true);
    unicodeWhole!.lastIndex = 0;
    expect(unicodeWhole?.test("cafés")).toBe(false);
  });
});

describe("R23-W1-03B: ^p cross-block true merge, image cleanup, and empty inline pruning", () => {
  it("truly merges paragraphs across ^p, removes spanned inline images, and strips empty inline shells", () => {
    const page = document.createElement("div");
    page.innerHTML = `<p>Hello <b>foo</b></p><p><i>bar</i> tail</p>`;
    document.body.appendChild(page);
    const panel = buildWriterFindReplacePanel(page, () => undefined);
    document.body.appendChild(panel);
    const findInp = panel.querySelector<HTMLInputElement>("#wo-writer-find-input")!;
    const repInp = panel.querySelector<HTMLInputElement>("#wo-writer-replace-input")!;
    findInp.value = "foo^pbar";
    findInp.dispatchEvent(new Event("input"));
    repInp.value = "JOINED";
    repInp.dispatchEvent(new Event("input"));
    panel.querySelector<HTMLElement>("[data-object-name='btnReplaceAll']")!.click();
    expect(page.querySelectorAll("p").length).toBe(1);
    expect(page.textContent).toBe("Hello JOINED tail");
    expect(page.querySelector("i")).toBeNull();

    page.innerHTML = `<p>A<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="/>B</p>`;
    findInp.value = "AB";
    findInp.dispatchEvent(new Event("input"));
    repInp.value = "Z";
    repInp.dispatchEvent(new Event("input"));
    panel.querySelector<HTMLElement>("[data-object-name='btnReplaceAll']")!.click();
    expect(page.querySelector("img")).toBeNull();
    expect(page.textContent).toBe("Z");
  });
});

describe("R23-W1-04: Paste form stripping, MSO list/style normalization, and table grid overlay", () => {
  it("strips form controls, converts mso-list paragraphs, and overlays merged table cells", () => {
    const dirtyHtml =
      `<style>p.MsoHeading { font-weight: bold; color: #ff0000; }</style>` +
      `<form action="https://evil.test"><p class="MsoHeading">Title<input value="bad"/><button>Click</button><select><option>Opt</option></select></p></form>` +
      `<p style="mso-list:l0 level1 lfo1"><!--[if !supportLists]--><span style="mso-list:Ignore">1. </span><!--[endif]-->Item One<o:p></o:p></p>` +
      `<p style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">2. </span>Item Two</p>`;
    const clean = sanitizePastedHtml(dirtyHtml);
    expect(clean).not.toMatch(/<(form|input|button|select|option|textarea)/i);
    expect(clean).toContain("<ol>");
    expect(clean).toContain("<li>Item One</li>");
    expect(clean).toMatch(/font-weight:\s*bold/);
    expect(normalizeMsoClipboardHtml(dirtyHtml)).not.toContain("o:p");

    const sourcePage = document.createElement("div");
    sourcePage.innerHTML = `<table><tr><td>A1</td><td>B1</td></tr><tr><td>A2</td><td>B2</td></tr></table>`;
    const firstTd = sourcePage.querySelector("td") as HTMLTableCellElement;
    const overlaid = tryOverlayHtmlTableIntoActiveCell(
      firstTd,
      `<table><tr><td colspan="2">MergedTop<input value="x"/></td></tr><tr><td>L2</td><td>R2</td></tr></table>`
    );
    expect(overlaid).toBe(true);
    expect(sourcePage.querySelector("input")).toBeNull();
    expect(sourcePage.querySelector("td")?.textContent).toContain("MergedTop");
  });
});

describe("R23-W1-05 & W1-06: Footnote wrapping/splitting, table footnotes, section page numbers & PDF", () => {
  it("collects table footnotes, resets section page numbers, evaluates SECTIONPAGES, and exports vector PDF", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const longNote = "脚注超长折行与跨页安全测试文本。".repeat(35);
    host.innerHTML =
      `<p>Sec1 Page1 <span data-wo-field-code="SECTIONPAGES">1</span></p>` +
      `<table><tr><td>Cell<sup data-wo-footnote-ref="1">[1]</sup></td></tr></table>` +
      `<hr data-wo-section-break="nextPage" data-wo-page-number-start="1" data-wo-page-number-format="lowerRoman" data-wo-section-margin-left-tw="2160"/>` +
      `<p>Sec2 Roman Page</p>` +
      `<section class="wo-footnote-store" data-wo-footnote-store="1"><div data-wo-footnote-id="1">${longNote}</div></section>`;
    const pages = paginateTypoFlow(extractTypoFlowFromPage(host), NORMAL_ENV);
    expect(pages[0]?.footnotes?.length).toBeGreaterThan(0);
    const sec2Page = pages.find((pg) => pg.sectionIndex === 1)!;
    expect(sec2Page.pageNumberDisplay).toBe(1);
    expect(sec2Page.pageNumberFormat).toBe("lowerRoman");
    expect(sec2Page.sectionMarginsTw?.leftTw).toBe(2160);
    const sec2El = renderTypoPage(sec2Page, pages.length, NORMAL_ENV, buildBaseDeco({ footerTemplate: "Page {PAGE} of {SECTIONPAGES}" }));
    expect(sec2El.textContent).toContain("Pageiof1");
    const pdfBytes = exportTypoPagesToVectorPdfBytes(pages, NORMAL_ENV, buildBaseDeco({ firstHeaderText: "Cover", isFirstPageDifferent: true, footerTemplate: "{PAGE}/{SECTIONPAGES}" }));
    expect(new TextDecoder("latin1").decode(pdfBytes)).toContain("%PDF-1.4");
    expect(evaluateWriterFieldCode("SECTIONPAGES", { sectionPages: 3, totalPages: 9 })).toBe("3");
  });
});

describe("R23-W1-07: Floating wrapPolygon collision side, span calculation, and DOCX roundtrip", () => {
  it("distinguishes left vs right floating obstacles and roundtrips wp:wrapPolygon vertices", async () => {
    const polyAttr = "0,0 10000,0 21600,21600 0,21600";
    const host = document.createElement("div");
    document.body.appendChild(host);
    host.innerHTML =
      `<p><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" ` +
      `style="float:right;width:120px;height:120px;" data-wo-wrap-mode="tight" data-wo-wrap-polygon="${polyAttr}"/>` +
      `${"右侧多边形绕排测试段落文字内容。".repeat(16)}</p>`;
    const blocks = extractTypoFlowFromPage(host);
    const firstBlock = blocks[0];
    expect(firstBlock?.kind === "paragraph" && firstBlock.paragraph.floatingZones?.[0]?.side).toBe("right");
    expect(paginateTypoFlow(blocks, NORMAL_ENV).length).toBeGreaterThanOrEqual(1);
    const xml = buildWrapPolygonXml([{ x: 0, y: 0 }, { x: 10800, y: 0 }, { x: 21600, y: 21600 }, { x: 0, y: 21600 }]);
    expect(xml).toContain("<wp:lineTo");
    const reimported = await importDocxBytesToWriterDoc(exportWriterDocToDocxBytes(host.innerHTML));
    expect(reimported.html).toContain("data-wo-wrap-polygon=");
  });
});

describe("R23-W1-08: Cross-paragraph comments, multi-line comment XML, tracked range delete & rail", () => {
  it("preserves formatting on tracked range deletion, cancels same-author ins, and roundtrips cross-block comments", async () => {
    const wrap = document.createElement("div");
    const page = document.createElement("div");
    wrap.appendChild(page);
    document.body.appendChild(wrap);
    page.innerHTML = `<p>Keep <b>BoldText</b> <ins class="wo-rev-ins">NewIns</ins> End</p>`;
    forceEnableWriterTrackChanges(page, () => undefined);
    const sel = window.getSelection()!;
    const range = document.createRange();
    range.setStart(page.querySelector("b")!.firstChild!, 0);
    range.setEnd(page.querySelector("ins")!.firstChild!, 6);
    sel.removeAllRanges();
    sel.addRange(range);
    applyWriterTrackedEdit(page, "deleteContentBackward", null, () => undefined);
    expect(page.querySelector("del.wo-rev-del b")?.textContent).toBe("BoldText");
    expect(page.querySelector("ins.wo-rev-ins")).toBeNull();

    page.innerHTML =
      `<p><span data-wo-comment="1" data-wo-comment-span-id="cm9" data-comment-author="Alice" data-comment-text="Line1\nLine2">PartA</span></p>` +
      `<p><span data-wo-comment="1" data-wo-comment-span-id="cm9" data-comment-author="Alice" data-comment-text="Line1\nLine2">PartB</span></p>`;
    expect(buildWriterReviewCards(page, () => undefined).length).toBe(1);
    syncWriterReviewAndDocMapPanes(page, () => undefined);
    expect(document.getElementById("wo-writer-review-rail")).not.toBeNull();
    const imported = await importDocxBytesToWriterDoc(exportWriterDocToDocxBytes(page.innerHTML));
    expect(imported.html).toContain("Line1\nLine2");
    expect(imported.html).toContain("PartB");
  });
});

describe("R23-W1-09A: Cross-reference bookmarks and TOF real page numbers", () => {
  it("roundtrips bookmark + REF/PAGEREF fields and resolves real page numbers in TOF and cross-refs", async () => {
    const page = document.createElement("div");
    document.body.appendChild(page);
    page.innerHTML =
      `<p>${buildCrossReferenceHtml("cap_fig_1", "1", "pageNumber")}</p>` +
      `<hr data-wo-page-break="1"/><hr data-wo-page-break="1"/>` +
      buildCaptionHtml("cap_fig_1", "figure", "System Topology", 1);
    refreshCrossReferencesInDom(page);
    expect(page.querySelector("[data-wo-cross-ref]")?.textContent).toBe("3");
    refreshAllFieldsInPage(page, 3);
    toggleAllFieldsCodeDisplay(page, 3);
    expect(page.querySelector("[data-wo-field-code]")?.textContent).toContain("PAGEREF");
    toggleAllFieldsCodeDisplay(page, 3);
    expect(page.querySelector("[data-wo-field-code]")?.textContent).toBe("3");
    openTableOfFiguresDialog(page, (html) => page.insertAdjacentHTML("afterbegin", html));
    const dlgBtns = document.querySelectorAll<HTMLButtonElement>("#wo-table-of-figures-dialog button");
    dlgBtns[dlgBtns.length - 1]?.click();
    expect(page.querySelector("[data-wo-tof='1']")?.textContent).toContain("3");
    const imported = await importDocxBytesToWriterDoc(exportWriterDocToDocxBytes(page.innerHTML));
    expect(imported.html).toContain('data-wo-bookmark="_Ref_cap_fig_1"');
    expect(imported.html).toContain("PAGEREF _Ref_cap_fig_1");
  });
});

describe("R23-W1-09B: Real table, math, OLE, and macro commands", () => {
  it("executes table, math, OLE, and macro commands with real DOM mutations", () => {
    const page = document.createElement("div");
    document.body.appendChild(page);
    page.innerHTML = `<h1>Chapter 1</h1><table><tr><td>15</td></tr><tr><td>25</td></tr><tr><td>=A1+A2</td></tr></table>`;
    let commits = 0;
    const onCommit = (): void => { commits += 1; };
    dispatchTableMathAndMacroCommands({ page, norm: "tableformuladepcalc", onCommitMutation: onCommit });
    expect(page.querySelectorAll("td")[2]?.textContent).toBe("40");
    page.querySelectorAll("td")[2]!.textContent = "";
    dispatchTableMathAndMacroCommands({ page, norm: "tablequickcalculate", payloadValue: "SUM", onCommitMutation: onCommit });
    expect(page.querySelectorAll("td")[2]?.textContent).toBe("40");
    dispatchTableMathAndMacroCommands({ page, norm: "ommlmathmltranslate", payloadValue: "<math><mfrac><mi>x</mi><mi>y</mi></mfrac></math>", onCommitMutation: onCommit });
    expect(page.querySelector("[data-wo-equation]")?.getAttribute("data-wo-mathml")).toContain("<mfrac>");
    dispatchTableMathAndMacroCommands({ page, norm: "inplaceoleactivate", onCommitMutation: onCommit });
    expect(page.querySelector("[data-wo-ole-object='1']")).not.toBeNull();
    dispatchTableMathAndMacroCommands({ page, norm: "runjsmacro", payloadValue: 'ActiveDocument.Paragraphs.Item(1).Range.Text = "MacroUpdated";', onCommitMutation: onCommit });
    expect(page.querySelector("h1")?.textContent).toBe("MacroUpdated");
    expect(commits).toBeGreaterThanOrEqual(4);
  });
});

describe("R23-W1-09C: Real security, layout, gov, and canvas commands", () => {
  it("executes security, layout, and gov commands with real DOM overlays, folding, and doc number proofing", () => {
    const page = document.createElement("div");
    document.body.appendChild(page);
    page.innerHTML = `<h1>Chapter 1</h1><p>国办发[26]第01号</p>`;
    let commits = 0;
    const onCommit = (): void => { commits += 1; };
    dispatchSecurityAndInspectionCommands({ page, norm: "dotmatrixwatermark", payloadValue: "SecUser", onCommitMutation: onCommit });
    expect(page.querySelector("[data-wo-security-watermark-layer] svg")).not.toBeNull();
    dispatchSecurityAndInspectionCommands({ page, norm: "regionprotection", onCommitMutation: onCommit });
    expect(page.querySelector("[data-wo-perm-start]")).not.toBeNull();
    dispatchSecurityAndInspectionCommands({ page, norm: "collaborationqrauth", onCommitMutation: onCommit });
    expect(document.getElementById("wo-collab-qr-auth-dialog")?.querySelector("svg")).not.toBeNull();
    dispatchLayoutAndMicroTypoCommands({ page, norm: "headingcollapse", onCommitMutation: onCommit });
    expect(page.querySelector("p")?.style.display).toBe("none");
    dispatchLayoutAndMicroTypoCommands({ page, norm: "bookreadingmode", onCommitMutation: onCommit });
    expect(document.getElementById("wo-writer-book-reading-overlay")).not.toBeNull();
    dispatchLayoutAndMicroTypoCommands({ page, norm: "bookletimposition", onCommitMutation: onCommit });
    expect(document.getElementById("wo-booklet-imposition-dialog")).not.toBeNull();
    dispatchGovAndStampCommands({ page, norm: "proofdocnumber", onCommitMutation: onCommit });
    expect(page.textContent).toContain("国办发〔2026〕1号");
    expect(commits).toBeGreaterThanOrEqual(4);
  });
});

describe("R23-W1-09D: WoWriterCanvas routing for proofdocnumber and importfromdevice", () => {
  it("routes proofdocnumber and importfromdevice cleanly through WoWriterCanvas with undo hook", () => {
    setWriterViewMode("web");
    let undoSnapCalls = 0;
    const canvasHost = renderWoWriterCanvas("<p>京政发(2026)第007号</p>", () => undefined, undefined, "r23-doc", () => { undoSnapCalls += 1; });
    document.body.appendChild(canvasHost);
    const activePage = document.getElementById("wo-writer-active-page")!;
    let clickedAccept = "";
    const origClick = WriterLiteNode.prototype.click;
    WriterLiteNode.prototype.click = function mockClick(this: WriterLiteNode): void {
      if (this.tagName === "INPUT" && this.type === "file") clickedAccept = this.accept;
      else origClick.call(this);
    };
    try {
      applyCommandToWriterPage("proofdocnumber");
      expect(activePage.textContent).toContain("京政发〔2026〕7号");
      expect(undoSnapCalls).toBeGreaterThanOrEqual(1);
      applyCommandToWriterPage("importfromdevice");
      expect(clickedAccept).toBe("image/*");
    } finally {
      WriterLiteNode.prototype.click = origClick;
    }
  });
});
