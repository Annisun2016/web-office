import ts from "typescript";
import { beforeEach, expect, it, vi } from "vitest";
import {
  buildCombineCharsHtml,
  buildTwoLinesHtml,
  mapUiBracketToCombineBracket
} from "../AsianLayoutModel";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import {
  HARD_PARAGRAPH_BREAK_SENTINEL,
  createDefaultFindOptions,
  expandReplacementTokens,
  findMatchSpansInText
} from "../FindReplaceQueryEngine";
import { getLineNumberingState, setLineNumberingState } from "../LineNumberingStore";
import {
  applyStyleDefinitionToPage,
  captureStyleRegistrySnapshot,
  findStyleDefinitionById,
  registerCustomStyle,
  resetStyleRegistryToDefault,
  restoreStyleRegistrySnapshot,
  toStyleCssMap,
  type StyleDefinition
} from "../StyleRegistry";
import {
  applyImportedDocxSetup,
  captureActiveWriterTabSetup,
  captureWriterUiExtraState,
  resetWriterTabSetupToDefault,
  restoreWriterUiExtraState
} from "../WoWriterCanvas";
import { refreshAllFieldsInPage, toggleAllFieldsCodeDisplay } from "../WriterAutoCorrectAndFields";
import { buildIndexedDomText, buildWriterFindReplacePanel } from "../WriterFindReplaceEngine";
import { applyContinuePreviousList, applyRestartNumberingAt } from "../WriterListContinuationEngine";
import {
  executeBatchMailMerge,
  parseCsvToMailRecords,
  parseMailMergeDataSourceText,
  replaceFieldPlaceholdersInHtml
} from "../WriterMailMergeEngine";
import { computeWordCountMetrics, extractCleanCountTexts } from "../WriterProofingAndTcscDialogs";
import { isWriterTrackChangesActive, setWriterTrackChangesActive } from "../WriterReviewAndOutlineEngine";
import { WriterTateChuYokoEngine } from "../WriterTateChuYokoEngine";
import { createWriterTypoPageView, type WriterTypoPageViewHost } from "../WriterTypoPageView";
import { decodeZipArchive, encodeZipStoreArchive, type ZipFileEntryInput } from "../ZipArchiveCodec";
import { createDefaultDocxSection } from "../docx/DocxAuxPartsCodec";
import { DocxFontDeobfuscationEngine } from "../docx/DocxFontDeobfuscationEngine";
import { NS_WORD_MAIN } from "../docx/DocxTypes";
import {
  DEFAULT_KINSOKU,
  NORMAL_DOTM_SECTION,
  NORMAL_DOTM_SETTINGS,
  NORMAL_PARAGRAPH_PROPS,
  NORMAL_RUN_PROPS,
  balancePageColumns,
  buildTypoViewIndex,
  caretGeometry,
  exportTypoPagesToVectorPdfBytes,
  extractTypoFlowFromPage,
  getBodyHeightTw,
  getBodyWidthTw,
  hitTestPagePoint,
  layoutTypoParagraphCached,
  paginateTypoFlow,
  paintTypoParagraph,
  paintVerticalPageBody,
  selectionRects,
  type TypoFlowBlock,
  type TypoLayoutEnvironment,
  type TypoPageDecorations,
  type TypoParagraph,
  type TypoTextMeasurer
} from "../typo";
import { WriterLiteNode, installWriterTestDom } from "./helpers/WriterTestDomHarness";

const NS_OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const R24_W1_OWNED_FILES: ReadonlyArray<string> = [
  "src/engines/docx/DocxTypes.ts",
  "src/engines/docx/DocxFontDeobfuscationEngine.ts",
  "src/engines/docx/DocxComplexFieldAndRangeHelper.ts",
  "src/engines/docx/DocxHeaderFooterPatchCodec.ts",
  "src/engines/docx/DocxTableStyleAndDropCapHelper.ts",
  "src/engines/docx/DocxAuxPartsCodec.ts",
  "src/engines/docx/DocxStylesAndNumberingCodec.ts",
  "src/engines/docx/DocxInlineImporter.ts",
  "src/engines/docx/DocxInlineExporter.ts",
  "src/engines/docx/DocxBlockImporter.ts",
  "src/engines/docx/DocxBlockExporter.ts",
  "src/engines/typo/TypoVerticalGeometry.ts",
  "src/engines/typo/TypoFontRegistry.ts",
  "src/engines/typo/TypoModel.ts",
  "src/engines/typo/TypoVerticalRenderer.ts",
  "src/engines/typo/TypoViewIndex.ts",
  "src/engines/typo/TypoPaginator.ts",
  "src/engines/typo/TypoVectorPdfExporter.ts",
  "src/engines/typo/TypoDocGrid.ts",
  "src/engines/typo/TypoParagraphLayouter.ts",
  "src/engines/typo/TypoAtomizer.ts",
  "src/engines/typo/TypoParagraphPainter.ts",
  "src/engines/typo/TypoDomModelExtractor.ts",
  "src/engines/WriterTypoPageView.ts",
  "src/engines/AsianLayoutModel.ts",
  "src/engines/WriterTateChuYokoEngine.ts",
  "src/engines/WriterMailMergeEngine.ts",
  "src/engines/FindReplaceQueryEngine.ts",
  "src/engines/WriterFindReplaceEngine.ts",
  "src/engines/WriterFindReplaceDomHelper.ts",
  "src/engines/WriterReviewAndOutlineEngine.ts",
  "src/engines/StyleRegistry.ts",
  "src/engines/WriterListContinuationEngine.ts",
  "src/engines/WriterProofingAndTcscDialogs.ts",
  "src/engines/WriterAutoCorrectAndFields.ts",
  "src/engines/WoWriterCanvas.ts",
  "src/engines/__tests__/Round24W1WriterDocxZeroBlindspot.test.ts"
];

function createFixedMeasurer(): TypoTextMeasurer {
  return {
    measureAdvanceTw: (textVal: string, _faceUnused, fontSizeTw: number): number =>
      Array.from(textVal).reduce((acc, ch) => acc + (ch.charCodeAt(0) > 127 ? fontSizeTw : Math.round(fontSizeTw * 0.55)), 0),
    measureExtentsTw: (_faceUnused, fontSizeTw: number) => ({
      ascentTw: Math.round(fontSizeTw * 0.86),
      descentTw: Math.round(fontSizeTw * 0.14)
    }),
    measureLayoutExtentsTw: (_faceUnused, fontSizeTw: number) => ({
      ascentTw: Math.round(fontSizeTw * 0.86),
      descentTw: Math.round(fontSizeTw * 0.14),
      isCjkFont: true
    })
  };
}

function createTestLayoutEnv(overrides?: Partial<TypoLayoutEnvironment["section"]>): TypoLayoutEnvironment {
  const section = { ...NORMAL_DOTM_SECTION, ...(overrides ?? {}) };
  const isVert =
    section.writingDirection === "verticalRl" ||
    section.writingDirection === "verticalLr" ||
    section.writingDirection === "rotate270";
  return {
    section,
    settings: NORMAL_DOTM_SETTINGS,
    kinsokuRules: DEFAULT_KINSOKU,
    measurer: createFixedMeasurer(),
    columnWidthTw: isVert ? getBodyHeightTw(section) : getBodyWidthTw(section),
    paragraphLayoutCache: new Map()
  };
}

function createStub2dContext(): CanvasRenderingContext2D {
  const stateObj = { font: "14px serif" };
  return {
    get font() { return stateObj.font; },
    set font(val: string) { stateObj.font = val; },
    save: () => undefined,
    restore: () => undefined,
    clearRect: () => undefined,
    fillRect: () => undefined,
    strokeRect: () => undefined,
    beginPath: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    stroke: () => undefined,
    fillText: () => undefined,
    measureText: (txt: string) => ({ width: Array.from(txt).length * 10, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 3 })
  } as unknown as CanvasRenderingContext2D;
}

function buildMinimalDocxBytes(
  bodyInnerXml: string,
  extraEntries?: ReadonlyArray<{ name: string; xml: string | Uint8Array }>
): Uint8Array {
  const enc = new TextEncoder();
  const docXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${NS_WORD_MAIN}" xmlns:r="${NS_OFFICE_REL}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">` +
    `<w:body>${bodyInnerXml}</w:body></w:document>`;
  const entries: ZipFileEntryInput[] = [{ fileName: "word/document.xml", content: enc.encode(docXml) }];
  for (const extra of extraEntries ?? []) {
    entries.push({
      fileName: extra.name,
      content: typeof extra.xml === "string" ? enc.encode(extra.xml) : extra.xml
    });
  }
  return encodeZipStoreArchive(entries);
}

function makeCustomStyleInput(
  overrides: Partial<Omit<StyleDefinition, "id" | "key" | "isCustom" | "canonicalName">>
): Omit<StyleDefinition, "id" | "key" | "isCustom" | "canonicalName"> {
  return {
    name: "自定义样式",
    tag: "p",
    kind: "paragraph",
    basedOn: "normal",
    nextStyle: "normal",
    fontFamily: "宋体",
    fontSizePt: 10.5,
    color: "#1f2329",
    isBold: false,
    isItalic: false,
    isUnderline: false,
    textAlign: "left",
    lineHeightRatio: 1,
    spaceBeforePt: 0,
    spaceAfterPt: 0,
    indentLeftCh: 0,
    isQuickStyle: true,
    ...overrides
  };
}

function createMinimalPageViewHost(onMutated: () => void): WriterTypoPageViewHost {
  return {
    getPageSetup: () => ({
      paperKey: "a4",
      landscape: false,
      marginTopTw: 1440,
      marginBottomTw: 1440,
      marginLeftTw: 1800,
      marginRightTw: 1800,
      gutterTw: 0,
      mirrorMargins: false,
      headerTw: 851,
      footerTw: 992,
      writingDirection: "horizontal"
    }),
    getDecorations: () => ({
      headerText: "",
      footerTemplate: "",
      headerBottomRule: false,
      isFirstPageDifferent: false,
      isOddEvenDifferent: false,
      lineNumbering: getLineNumberingState(),
      paperBackgroundCss: "#ffffff"
    }),
    onSelectionChange: () => undefined,
    onObjectFocus: () => undefined,
    onContentMutated: onMutated,
    setHeaderFooterText: () => undefined,
    onHeaderFooterEditingChange: () => undefined
  };
}

function auditSingleFileAst(relPath: string): string[] {
  const allowedSingleLetters = new Set(["i", "j", "k"]);
  const fullPath = `${ts.sys.getCurrentDirectory()}/${relPath}`;
  const sourceCode = ts.sys.readFile(fullPath, "utf8") ?? "";
  if (!sourceCode) return [`${relPath}: unreadable`];
  const sf = ts.createSourceFile(fullPath, sourceCode, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const violations: string[] = [];
  const inspectNode = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      violations.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} 禁止 any`);
    }
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      violations.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} 禁止空 catch`);
    }
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      const ident = node.name.text;
      if (ident.length === 1 && !allowedSingleLetters.has(ident)) {
        violations.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.name.getStart(sf)).line + 1} 单字母变量 ${ident}`);
      }
    }
    const isFunc =
      ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) || ts.isConstructorDeclaration(node);
    if (isFunc && node.body && ts.isBlock(node.body)) {
      const rawBody = sourceCode.slice(node.body.getStart(sf) + 1, node.body.getEnd() - 1);
      const effectiveLines = rawBody
        .split(/\r?\n/)
        .map((ln: string) => ln.trim())
        .filter((ln: string) => ln.length > 0 && !ln.startsWith("//") && !ln.startsWith("/*") && !ln.startsWith("*") && ln !== "{" && ln !== "}");
      if (effectiveLines.length > 40) {
        violations.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} 函数超长(${effectiveLines.length}行)`);
      }
    }
    ts.forEachChild(node, inspectNode);
  };
  inspectNode(sf);
  return violations;
}

beforeEach(() => {
  installWriterTestDom(vi.stubGlobal);
  (WriterLiteNode.prototype as unknown as { getContext: () => CanvasRenderingContext2D }).getContext = () => createStub2dContext();
  vi.stubGlobal("MutationObserver", class { public observe(): void {} public disconnect(): void {} });
  vi.stubGlobal("ResizeObserver", class { public observe(): void {} public disconnect(): void {} });
  resetStyleRegistryToDefault();
  resetWriterTabSetupToDefault();
});

it("R24-W1-00: 扫描全部 R24-W1 生产文件与测试文件，确保 100% 符合 AST 质量红线", () => {
  const allViolations = R24_W1_OWNED_FILES.flatMap((relPath) => auditSingleFileAst(relPath));
  expect(allViolations).toEqual([]);
});

it("R24-W1-01A: 支持嵌套 IF+PAGE 复杂域、保留 instr 区间书签与修订 instrText 且 REF \\h 不嵌套 <a>", async () => {
  const bodyXml =
    `<w:p>` +
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> IF </w:instrText></w:r>` +
    `<w:bookmarkStart w:id="1" w:name="bm_in_instr"/><w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
    `<w:ins w:id="2" w:author="Alice"><w:r><w:instrText>PAGE</w:instrText></w:r></w:ins>` +
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>2</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>` +
    `<w:bookmarkEnd w:id="1"/><w:r><w:instrText xml:space="preserve"> &gt; 1 "续页" "首页" </w:instrText></w:r>` +
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>续页</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>` +
    `</w:p><w:p>` +
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> REF target_bm \\h </w:instrText></w:r>` +
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:hyperlink w:anchor="target_bm"><w:r><w:t>第一章</w:t></w:r></w:hyperlink>` +
    `<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;
  const imported = await importDocxBytesToWriterDoc(buildMinimalDocxBytes(bodyXml));
  expect(imported.html).toContain("IF { PAGE }");
  expect(imported.html).toContain(`id="bm_in_instr"`);
  expect(imported.html).not.toMatch(/<a\b[^>]*>[\s\S]*<a\b/i);
});

it("R24-W1-01B: 跨 <w:ins> 闭合批注不泄漏吞噬后续段落，且书签/批注交错重叠保留全部中间文本", async () => {
  const commentsXml =
    `<?xml version="1.0" encoding="UTF-8"?><w:comments xmlns:w="${NS_WORD_MAIN}">` +
    `<w:comment w:id="9" w:author="Reviewer"><w:p><w:r><w:t>审阅意见</w:t></w:r></w:p></w:comment></w:comments>`;
  const bodyXml =
    `<w:p><w:commentRangeStart w:id="9"/><w:r><w:t>批注前半</w:t></w:r>` +
    `<w:bookmarkStart w:id="5" w:name="bm_overlap"/><w:r><w:t>交错中段</w:t></w:r>` +
    `<w:ins w:id="3" w:author="Bob"><w:r><w:t>修订内结尾</w:t></w:r><w:commentRangeEnd w:id="9"/><w:r><w:t>批注外修订</w:t></w:r></w:ins>` +
    `<w:r><w:t>书签尾</w:t></w:r><w:bookmarkEnd w:id="5"/></w:p>` +
    `<w:p><w:r><w:t>后续独立段落绝不被批注包裹</w:t></w:r></w:p>`;
  const imported = await importDocxBytesToWriterDoc(
    buildMinimalDocxBytes(bodyXml, [{ name: "word/comments.xml", xml: commentsXml }])
  );
  const page = document.createElement("div");
  page.innerHTML = imported.html;
  const commentCombined = Array.from(page.querySelectorAll("[data-wo-comment]")).map((sp) => sp.textContent).join("");
  expect(commentCombined).toContain("交错中段");
  expect(commentCombined).toContain("修订内结尾");
  expect(commentCombined).not.toContain("批注外修订");
  expect(commentCombined).not.toContain("后续独立段落绝不被批注包裹");
  expect(page.textContent).toContain("书签尾");
});

it("R24-W1-02A: 邮件合并转义 HTML 防存储型 XSS、不跨越 < 标签，支持 RFC 4180 CSV 与 JSON 数组", () => {
  const tpl = `<p>比较 a &lt;&lt; b</p><p><span>&lt;&lt;name&gt;&gt;</span>: &lt;&lt;payload&gt;&gt;</p>`;
  const safeOut = replaceFieldPlaceholdersInHtml(tpl, {
    name: `O'Connor & Co`,
    payload: `<img src=x onerror="alert(1)">`
  });
  expect(safeOut).toContain("O&#39;Connor &amp; Co");
  expect(safeOut).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  expect(safeOut).not.toContain("<img src=x");

  const rfcCsv = `姓名,地址,备注\n"张, 三","北京市""海淀区""","正常"\n"李四","上海市,浦东","A&B"`;
  const parsedCsv = parseCsvToMailRecords(rfcCsv);
  expect(parsedCsv.records[0]?.values["姓名"]).toBe("张, 三");
  expect(parsedCsv.records[0]?.values["地址"]).toBe(`北京市"海淀区"`);

  const jsonSrc = JSON.stringify([
    { 姓名: "王五", 部门: "研发<一组>" },
    { 姓名: "赵六", 部门: "财务部", 金额: 1280 }
  ]);
  const parsedJson = parseMailMergeDataSourceText(jsonSrc, "contacts.json");
  expect(parsedJson.columns).toEqual(["姓名", "部门", "金额"]);
  expect(parsedJson.records[1]?.values["金额"]).toBe("1280");
});

it("R24-W1-02B: 支持 data-wo-merge-next 同页推进收件人记录，并在 DOCX 往返 NEXT 域", async () => {
  const labelTpl =
    `<p>标签A：&lt;&lt;姓名&gt;&gt;<span data-wo-merge-next="1">«Next Record»</span>标签B：&lt;&lt;姓名&gt;&gt;</p>`;
  const mergedHtml = executeBatchMailMerge(labelTpl, [{ 姓名: "甲" }, { 姓名: "乙" }, { 姓名: "丙" }]);
  const splitPages = mergedHtml.split("data-wo-page-break");
  expect(splitPages.length).toBe(2);
  expect(splitPages[0]).toContain("标签A：甲");
  expect(splitPages[0]).toContain("标签B：乙");
  expect(splitPages[0]).not.toContain("Next Record");
  expect(splitPages[1]).toContain("标签A：丙");

  const docxBytes = exportWriterDocToDocxBytes(
    `<p>收件人<span data-wo-merge-next="1" data-wo-field-code="NEXT">«Next Record»</span>下一位</p>`
  );
  const reimported = await importDocxBytesToWriterDoc(docxBytes);
  expect(reimported.html).toContain(`data-wo-merge-next="1"`);
});

it("R24-W1-03: <w:ruby> 多字词逐对拆分导出、Typo 逐字独立拼音提取绘制与首行预留高度", async () => {
  const multiRubyHtml =
    `<p><ruby data-wo-ruby-align="center" data-wo-ruby-hps="12">` +
    `<b style="color:#ff0000">中</b><rt style="font-size:6pt">zhōng</rt>` +
    `<span style="color:#0055aa">国</span><rt style="font-size:6pt">guó</rt>` +
    `</ruby></p>`;
  const exportedBytes = exportWriterDocToDocxBytes(multiRubyHtml);
  const zipMap = await decodeZipArchive(exportedBytes);
  const docXml = new TextDecoder().decode(zipMap.get("word/document.xml")!);
  expect((docXml.match(/<w:ruby>/g) ?? []).length).toBe(2);
  expect(docXml).toContain("zhōng");
  expect(docXml).toContain("guó");
  expect(docXml).toContain("<w:b/>");

  const pageEl = document.createElement("div");
  pageEl.innerHTML = multiRubyHtml;
  const paraBlock = extractTypoFlowFromPage(pageEl)[0] as Extract<TypoFlowBlock, { kind: "paragraph" }>;
  expect(paraBlock.paragraph.runs.map((runItem) => runItem.props.ruby?.rubyText)).toEqual(["zhōng", "guó"]);

  const env = createTestLayoutEnv();
  const plainPara: TypoParagraph = {
    runs: [{ text: "中国", props: { ...NORMAL_RUN_PROPS } }],
    props: { ...NORMAL_PARAGRAPH_PROPS },
    markProps: { ...NORMAL_RUN_PROPS }
  };
  const plainLayout = layoutTypoParagraphCached(plainPara, env);
  const rubyLayout = layoutTypoParagraphCached(paraBlock.paragraph, env);
  expect(rubyLayout.lines[0]!.baselineTw).toBeGreaterThan(plainLayout.lines[0]!.baselineTw);

  const renderHost = document.createElement("div");
  paintTypoParagraph(renderHost, rubyLayout, paraBlock.paragraph, { leftPx: 0, topPx: 0 }, env.measurer);
  expect(renderHost.textContent).toContain("zhōng");
  expect(renderHost.textContent).toContain("guó");
});

it("R24-W1-04A: TypoViewIndex 在 verticalRl 与 rotate270(btLr) 下精确映射光标/点击命中/选区与竖排绘制", () => {
  const para: TypoParagraph = {
    runs: [{ text: "天地玄黄宇宙洪荒", props: { ...NORMAL_RUN_PROPS } }],
    props: { ...NORMAL_PARAGRAPH_PROPS },
    markProps: { ...NORMAL_RUN_PROPS },
    listMarker: { text: "一、", props: { ...NORMAL_RUN_PROPS } }
  };
  const envRl = createTestLayoutEnv({ writingDirection: "verticalRl" });
  const pagesRl = paginateTypoFlow([{ kind: "paragraph", paragraph: para }], envRl);
  const vIdxRl = buildTypoViewIndex(pagesRl, envRl);
  const caretStartRl = caretGeometry(vIdxRl, { block: 0, offset: 0 })!;
  const caretNextRl = caretGeometry(vIdxRl, { block: 0, offset: 2 })!;
  expect(caretStartRl.leftTw).toBeGreaterThan(envRl.section.pageWidthTw / 2);
  expect(caretNextRl.topTw).toBeGreaterThan(caretStartRl.topTw);
  const hitRl = hitTestPagePoint(vIdxRl, 0, caretNextRl.leftTw, caretNextRl.topTw + 10);
  expect(hitRl?.offset).toBeGreaterThanOrEqual(1);
  expect(selectionRects(vIdxRl, { block: 0, offset: 0 }, { block: 0, offset: 3 }).length).toBeGreaterThan(0);

  const envBtLr = createTestLayoutEnv({ writingDirection: "rotate270" });
  const pagesBtLr = paginateTypoFlow([{ kind: "paragraph", paragraph: para }], envBtLr);
  const vIdxBtLr = buildTypoViewIndex(pagesBtLr, envBtLr);
  const caretStartBt = caretGeometry(vIdxBtLr, { block: 0, offset: 0 })!;
  const caretNextBt = caretGeometry(vIdxBtLr, { block: 0, offset: 2 })!;
  expect(caretStartBt.leftTw).toBeLessThan(envBtLr.section.pageWidthTw / 2);
  expect(caretNextBt.topTw).toBeLessThan(caretStartBt.topTw);

  const vertHost = document.createElement("div");
  paintVerticalPageBody(vertHost, pagesBtLr[0]!, envBtLr, envBtLr.measurer, (src) => src.cloneNode(true) as HTMLElement);
  expect(vertHost.textContent).toContain("一、");
});

it("R24-W1-04B: 支持竖排页矢量 PDF 旋转矩阵输出与 DOCX 节级/单元格级 <w:textDirection> 双向往返", async () => {
  const para: TypoParagraph = {
    runs: [{ text: "竖排输出验证", props: { ...NORMAL_RUN_PROPS } }],
    props: { ...NORMAL_PARAGRAPH_PROPS },
    markProps: { ...NORMAL_RUN_PROPS }
  };
  const envRl = createTestLayoutEnv({ writingDirection: "verticalRl" });
  const pagesRl = paginateTypoFlow([{ kind: "paragraph", paragraph: para }], envRl);
  const pdfDeco: TypoPageDecorations = {
    headerText: "",
    footerTemplate: "",
    headerBottomRule: false,
    showCropMarks: false,
    isFirstPageDifferent: false,
    isOddEvenDifferent: false,
    watermarkText: ""
  };
  const pdfBytes = exportTypoPagesToVectorPdfBytes(pagesRl, envRl, pdfDeco);
  expect(new TextDecoder().decode(pdfBytes)).toContain("Tm");

  const baseSection = { ...createDefaultDocxSection(), textDirection: "verticalRl" as const };
  const tableHtml = `<table><tr><td data-text-direction="rotate270"><p>竖排格</p></td></tr></table>`;
  const docxBytes = exportWriterDocToDocxBytes(tableHtml, { section: baseSection });
  const reimported = await importDocxBytesToWriterDoc(docxBytes);
  expect(reimported.section.textDirection).toBe("verticalRl");
  expect(reimported.html).toContain(`data-text-direction="rotate270"`);
});

it("R24-W1-05: 查找替换精准命中 ^p/^p^p/文字^p，区分替换串 ^p(真拆分 <p>) 与 ^l(<br>)，支持捕获组与 \\\\", () => {
  expect(
    expandReplacementTokens("$2-\\1\\\\尾^p新段^l软行", "foo-bar", "", ["foo", "bar"], {
      hardBreakSentinel: HARD_PARAGRAPH_BREAK_SENTINEL
    })
  ).toBe(`bar-foo\\尾${HARD_PARAGRAPH_BREAK_SENTINEL}新段\n软行`);

  const page = document.createElement("div");
  page.innerHTML = `<p class="body-p">第一段</p><p><br></p><p class="body-p">第二段；下半句</p>`;
  document.body.appendChild(page);
  expect(findMatchSpansInText(buildIndexedDomText(page).combinedText, { ...createDefaultFindOptions(), queryText: "^p^p" }).length).toBe(1);

  const panel = buildWriterFindReplacePanel(page, () => undefined);
  document.body.appendChild(panel);
  const findInp = panel.querySelector<HTMLInputElement>("#wo-writer-find-input")!;
  const repInp = panel.querySelector<HTMLInputElement>("#wo-writer-replace-input")!;
  const replaceAllBtn = panel.querySelector<HTMLElement>("[data-object-name='btnReplaceAll']")!;
  const execReplaceAll = (queryStr: string, replaceStr: string): void => {
    findInp.value = queryStr;
    findInp.dispatchEvent(new Event("input"));
    repInp.value = replaceStr;
    repInp.dispatchEvent(new Event("input"));
    replaceAllBtn.click();
  };

  execReplaceAll("^p^p", "^p");
  expect(page.querySelectorAll("p").length).toBe(2);

  execReplaceAll("；", "^p");
  expect(page.querySelectorAll("p").length).toBe(3);
  expect(page.querySelectorAll("p")[1]?.textContent).toBe("第二段");
  expect(page.querySelectorAll("p")[2]?.textContent).toBe("下半句");

  execReplaceAll("第一段^p", "合并首段^l");
  expect(page.querySelectorAll("p").length).toBe(2);
  expect(page.querySelectorAll("p")[0]?.innerHTML).toContain("<br>");
  expect(page.querySelectorAll("p")[0]?.textContent).toBe("合并首段第二段");
});

it("R24-W1-06: 首字下沉原生按 dropCap.lines 让位缩进、保留首字文本，且 DOCX 按双 <w:p> 拆分与合并还原", async () => {
  const env = createTestLayoutEnv();
  const basePoem = "春江潮水连海平海上明月共潮生滟滟随波千万里何处春江无月明江流宛转绕芳甸月照花林皆似霰空里流霜不觉飞汀上白沙看不见";
  const longText = basePoem + basePoem;
  const plainPara: TypoParagraph = {
    runs: [{ text: longText, props: { ...NORMAL_RUN_PROPS } }],
    props: { ...NORMAL_PARAGRAPH_PROPS },
    markProps: { ...NORMAL_RUN_PROPS }
  };
  const droppedPara: TypoParagraph = {
    ...plainPara,
    dropCap: { mode: "dropped", charText: "春", lines: 3, distTw: 120, fontFamily: "宋体" }
  };
  const plainLayout = layoutTypoParagraphCached(plainPara, env);
  const droppedLayout = layoutTypoParagraphCached(droppedPara, env);
  expect(droppedLayout.lines[0]!.leftTw).toBeGreaterThan(plainLayout.lines[0]!.leftTw);
  expect(droppedLayout.lines[2]!.leftTw).toBeGreaterThan(plainLayout.lines[2]!.leftTw);
  expect(droppedLayout.lines[3]!.leftTw).toBe(0);

  const dropHtml = `<p data-wo-drop-cap="dropped" data-wo-drop-lines="3" data-wo-drop-dist-pt="6"><span data-wo-drop-char="1">春</span>江潮水连海平</p>`;
  const pageEl = document.createElement("div");
  pageEl.innerHTML = dropHtml;
  const extractedPara = (extractTypoFlowFromPage(pageEl)[0] as Extract<TypoFlowBlock, { kind: "paragraph" }>).paragraph;
  expect(extractedPara.runs.map((runItem) => runItem.text).join("")).toBe("春江潮水连海平");

  const docxBytes = exportWriterDocToDocxBytes(dropHtml);
  const zipMap = await decodeZipArchive(docxBytes);
  const docXml = new TextDecoder().decode(zipMap.get("word/document.xml")!);
  expect(docXml).toContain(`w:dropCap="drop"`);
  expect((docXml.match(/<w:p>/g) ?? []).length + (docXml.match(/<w:p\s/g) ?? []).length).toBe(2);

  const reimported = await importDocxBytesToWriterDoc(docxBytes);
  expect(reimported.html).toContain(`data-wo-drop-cap="dropped"`);
  expect(reimported.html).toContain(`data-wo-drop-char="1"`);
});

it("R24-W1-07: 双行合一 / 合并字符 / 纵中横三端属性统一与 TypoParagraphPainter 双排半字号绘制", async () => {
  expect(mapUiBracketToCombineBracket("paren")).toBe("round");
  const twoLinesHtml = buildTwoLinesHtml("人民", "paren");
  const combineHtml = buildCombineCharsHtml("共和国", "SimSun", 12);
  const tcyHtml = WriterTateChuYokoEngine.renderTateChuYokoHtml("2026年");

  const docxBytes = exportWriterDocToDocxBytes(`<p>${twoLinesHtml}${combineHtml}</p>${tcyHtml}`);
  const zipMap = await decodeZipArchive(docxBytes);
  const docXml = new TextDecoder().decode(zipMap.get("word/document.xml")!);
  expect(docXml).toMatch(/w:combine="(?:1|true)"/);
  expect(docXml).toContain(`w:combineBrackets="round"`);
  expect(docXml).toContain(`w:vert="1"`);
  expect(docXml).toContain(`w:vertCompress="1"`);

  const reimported = await importDocxBytesToWriterDoc(docxBytes);
  expect(reimported.html).toContain(`data-wo-two-lines="1"`);
  expect(reimported.html).toContain(`data-wo-tcy="1"`);

  const pageEl = document.createElement("div");
  pageEl.innerHTML = `<p>${twoLinesHtml}</p>`;
  const para = (extractTypoFlowFromPage(pageEl)[0] as Extract<TypoFlowBlock, { kind: "paragraph" }>).paragraph;
  const env = createTestLayoutEnv();
  const layout = layoutTypoParagraphCached(para, env);
  const renderHost = document.createElement("div");
  paintTypoParagraph(renderHost, layout, para, { leftPx: 0, topPx: 0 }, env.measurer);
  expect(renderHost.textContent).toContain("人");
  expect(renderHost.textContent).toContain("民");
  expect(renderHost.textContent).toContain("(");
  expect(renderHost.textContent).toContain(")");
});

it("R24-W1-08A: balancePageColumns 保段距且遵守 keepNext，连续分节默认退回单栏，纯表格页命中当页", async () => {
  const envCols: TypoLayoutEnvironment = {
    ...createTestLayoutEnv(),
    columnWidthTw: 3800,
    columns: { widthsTw: [3800, 3800], spacingsTw: [425], hasLineBetween: false }
  };
  const headingPara: TypoParagraph = {
    runs: [{ text: "小标题不能孤立在第一栏底部", props: { ...NORMAL_RUN_PROPS, bold: true } }],
    props: { ...NORMAL_PARAGRAPH_PROPS, spacingBeforeTw: 240, spacingAfterTw: 120, keepNext: true },
    markProps: { ...NORMAL_RUN_PROPS }
  };
  const bodyPara: TypoParagraph = {
    runs: [{ text: "紧跟小标题的正文内容段落第一行与第二行文本。", props: { ...NORMAL_RUN_PROPS } }],
    props: { ...NORMAL_PARAGRAPH_PROPS, spacingAfterTw: 200 },
    markProps: { ...NORMAL_RUN_PROPS }
  };
  const pages = paginateTypoFlow(
    [{ kind: "paragraph", paragraph: bodyPara }, { kind: "paragraph", paragraph: headingPara }, { kind: "paragraph", paragraph: bodyPara }],
    envCols
  );
  balancePageColumns(pages[0]!, 2);
  const headingItem = pages[0]!.items.find((it) => it.kind === "line" && it.blockIndex === 1);
  const nextBodyItem = pages[0]!.items.find((it) => it.kind === "line" && it.blockIndex === 2 && it.lineIndex === 0);
  expect(headingItem?.columnIndex).toBe(nextBodyItem?.columnIndex);

  const sectContXml =
    `<w:p><w:pPr><w:sectPr><w:cols w:num="2"/></w:sectPr></w:pPr><w:r><w:t>双栏节</w:t></w:r></w:p>` +
    `<w:p><w:r><w:t>无 cols 默认退回单栏节</w:t></w:r></w:p><w:sectPr><w:type w:val="continuous"/></w:sectPr>`;
  const contDoc = await importDocxBytesToWriterDoc(buildMinimalDocxBytes(sectContXml));
  expect(contDoc.section.columns.widthsTw.length).toBe(1);

  const envSingle = createTestLayoutEnv();
  const tableOnlyPages = paginateTypoFlow([{ kind: "opaque", heightTw: 2400, spacingBeforeTw: 0, spacingAfterTw: 0 }], envSingle);
  expect(hitTestPagePoint(buildTypoViewIndex(tableOnlyPages, envSingle), 0, 2000, 3000)?.block).toBe(0);
});

it("R24-W1-08B: WriterTypoPageView 拦截 WebKit compositionend 同帧紧随的重复 input 双倍上屏", () => {
  const sourcePage = document.createElement("div");
  sourcePage.innerHTML = `<p>初始</p>`;
  document.body.appendChild(sourcePage);
  let mutationCount = 0;
  const pageView = createWriterTypoPageView(sourcePage, createMinimalPageViewHost(() => { mutationCount += 1; }));
  document.body.appendChild(pageView.element);
  pageView.start();
  const imeInput = pageView.element.querySelector<HTMLTextAreaElement>("textarea");
  expect(imeInput).not.toBeNull();
  if (imeInput) {
    imeInput.value = "中文";
    imeInput.dispatchEvent({ type: "compositionstart" } as unknown as Event);
    imeInput.dispatchEvent({ type: "compositionend", data: "中文" } as unknown as Event);
    const countAfterComp = mutationCount;
    imeInput.value = "中文";
    imeInput.dispatchEvent({ type: "input", data: "中文", isComposing: false } as unknown as Event);
    expect(mutationCount).toBe(countAfterComp);
  }
  pageView.destroy();
});

it("R24-W1-09A: 形状/文本框内列表与嵌套表往返，富页眉改字保留原 <w:drawing>/<w:tbl> 且不漏新水印", async () => {
  const richShapeHtml =
    `<div data-wo-textbox="1" style="width:240px;height:140px;">` +
    `<p style="text-align:center"><b>框标题</b></p><ol><li>条目一</li></ol><table><tr><td>框内表</td></tr></table></div>`;
  const shapeBytes = exportWriterDocToDocxBytes(richShapeHtml);
  const shapeZip = await decodeZipArchive(shapeBytes);
  const shapeDocXml = new TextDecoder().decode(shapeZip.get("word/document.xml")!);
  expect(shapeDocXml).toContain("<w:txbxContent");
  expect(shapeDocXml).toContain("<w:tbl>");
  const shapeReimported = await importDocxBytesToWriterDoc(shapeBytes);
  expect(shapeReimported.html).toContain("框标题");
  expect(shapeReimported.html).toContain("<table");

  const rawHdrXml =
    `<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="${NS_WORD_MAIN}" xmlns:r="${NS_OFFICE_REL}">` +
    `<w:tbl><w:tr><w:tc><w:p><w:r><w:drawing><w:docPr id="1" name="Logo"/></w:drawing></w:r></w:p></w:tc>` +
    `<w:tc><w:p><w:r><w:t>旧公司抬头</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:hdr>`;
  const rawHdrRels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/></Relationships>`;
  const hfExported = exportWriterDocToDocxBytes("<p>正文</p>", {
    watermark: { text: "绝密资料" },
    headerFooter: {
      headerText: "新集团抬头", footerTemplate: "", isFirstPageDifferent: false, isOddEvenDifferent: false, hasHeaderBottomRule: true,
      rawHeaderParts: {
        default: {
          xmlText: rawHdrXml, relsXmlText: rawHdrRels, renderedTextSnapshot: "旧公司抬头",
          mediaEntries: [{ fileName: "word/media/logo.png", bytes: new Uint8Array([137, 80, 78, 71]), extension: "png", mimeType: "image/png" }]
        }
      }
    }
  });
  const hfZip = await decodeZipArchive(hfExported);
  const patchedHdr = new TextDecoder().decode(hfZip.get("word/header1.xml")!);
  expect(patchedHdr).toContain("<w:drawing>");
  expect(patchedHdr).toContain("新集团抬头");
  expect(patchedHdr).toContain("绝密资料");
  expect(hfZip.has("word/media/logo.png")).toBe(true);
});

it("R24-W1-09B: 通过 DocxFontDeobfuscationEngine 解析 word/fontTable.xml 并按 GUID 解混淆 .odttf", async () => {
  const rawSfnt = new Uint8Array(40);
  rawSfnt.set([0x00, 0x01, 0x00, 0x00], 0);
  const fontKey = "{10111213-2122-3132-4142-515253545556}";
  const obfuscated = DocxFontDeobfuscationEngine.deobfuscateFont(rawSfnt, fontKey);
  expect(obfuscated[0]).not.toBe(0x00);
  const fontTableXml = `<w:fonts xmlns:w="${NS_WORD_MAIN}" xmlns:r="${NS_OFFICE_REL}"><w:font w:name="CustomSong"><w:embedRegular r:id="rIdF1" w:fontKey="${fontKey}"/></w:font></w:fonts>`;
  const fontRelsXml = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdF1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/font" Target="fonts/f1.odttf"/></Relationships>`;
  const docxWithFont = buildMinimalDocxBytes("<w:p><w:r><w:t>嵌入字体</w:t></w:r></w:p>", [
    { name: "word/fontTable.xml", xml: fontTableXml },
    { name: "word/_rels/fontTable.xml.rels", xml: fontRelsXml },
    { name: "word/fonts/f1.odttf", xml: obfuscated }
  ]);
  const importedDoc = await importDocxBytesToWriterDoc(docxWithFont);
  expect(Array.from(importedDoc.embeddedFonts!.get("CustomSong")!.slice(0, 4))).toEqual([0x00, 0x01, 0x00, 0x00]);
});

it("R24-W1-10A: 解析并往返 <w:tblStylePr> 条件底纹/加粗，修复子样式字体颜色防父覆盖与 linked 局部选区包裹", async () => {
  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="${NS_WORD_MAIN}">` +
    `<w:style w:type="table" w:styleId="GridAccent1"><w:name w:val="Grid Table Accent 1"/>` +
    `<w:tblStylePr w:type="firstRow"><w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr><w:tcPr><w:shd w:val="clear" w:fill="1D4ED8"/></w:tcPr></w:tblStylePr>` +
    `<w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:val="clear" w:fill="DBEAFE"/></w:tcPr></w:tblStylePr></w:style></w:styles>`;
  const tblBody =
    `<w:tbl><w:tblPr><w:tblStyle w:val="GridAccent1"/><w:tblLook w:val="04A0" w:firstRow="1" w:noHBand="0"/></w:tblPr>` +
    `<w:tr><w:tc><w:p><w:r><w:t>表头</w:t></w:r></w:p></w:tc></w:tr>` +
    `<w:tr><w:tc><w:p><w:r><w:t>条带行</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
  const imported = await importDocxBytesToWriterDoc(buildMinimalDocxBytes(tblBody, [{ name: "word/styles.xml", xml: stylesXml }]));
  expect(imported.html.toLowerCase()).toContain("#1d4ed8");
  expect(imported.html.toLowerCase()).toContain("#dbeafe");
  const reZip = await decodeZipArchive(exportWriterDocToDocxBytes(imported.html));
  const reStylesXml = new TextDecoder().decode(reZip.get("word/styles.xml")!);
  expect(reStylesXml).toContain(`w:styleId="GridAccent1"`);
  expect(reStylesXml).toContain(`w:type="firstRow"`);

  const parentStyle = registerCustomStyle(makeCustomStyleInput({ name: "父样式A", fontFamily: "SimHei", color: "#112233", isBold: true }));
  const childStyle = registerCustomStyle(makeCustomStyleInput({ name: "子样式B", kind: "linked", basedOn: parentStyle.id, fontFamily: "KaiTi", color: "#aa0000" }));
  expect(toStyleCssMap(childStyle)["font-family"]).toContain("KaiTi");
  expect(toStyleCssMap(childStyle).color).toBe("#aa0000");

  const pageEl = document.createElement("div");
  pageEl.innerHTML = `<p>前文局部高亮后文</p>`;
  document.body.appendChild(pageEl);
  const rng = document.createRange();
  rng.setStart(pageEl.querySelector("p")!.firstChild as unknown as Node, 2);
  rng.setEnd(pageEl.querySelector("p")!.firstChild as unknown as Node, 6);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(rng);
  applyStyleDefinitionToPage(pageEl, childStyle);
  expect(pageEl.querySelector("p")?.getAttribute("data-wo-style-id")).toBeNull();
  const inlineStyledSpan = pageEl.querySelector("p span");
  expect(inlineStyledSpan?.textContent).toBe("局部高亮");
  expect(inlineStyledSpan?.getAttribute("style") ?? "").toContain("KaiTi");
});

it("R24-W1-10B: 切换/重置多标签时完全隔离修订追踪开关、自定义样式注册表与行号配置", () => {
  setWriterTrackChangesActive(true);
  setLineNumberingState({
    isEnabled: true, startAt: 5, countBy: 2, distanceMm: 4, restartMode: "continuous", isBlankLineSkipped: true
  });
  const tabACustom = registerCustomStyle(makeCustomStyleInput({ name: "标签A专属样式", color: "#ff5500" }));
  const tabAExtra = captureWriterUiExtraState();
  expect(captureStyleRegistrySnapshot().customStyles.some((st) => st.id === tabACustom.id)).toBe(true);

  resetWriterTabSetupToDefault();
  expect(isWriterTrackChangesActive()).toBe(false);
  expect(getLineNumberingState().isEnabled).toBe(false);
  expect(findStyleDefinitionById(tabACustom.id)).toBeUndefined();

  restoreWriterUiExtraState(tabAExtra);
  expect(isWriterTrackChangesActive()).toBe(true);
  expect(getLineNumberingState().startAt).toBe(5);
  expect(findStyleDefinitionById(tabACustom.id)?.color).toBe("#ff5500");

  restoreStyleRegistrySnapshot(undefined);
  expect(findStyleDefinitionById(tabACustom.id)).toBeUndefined();

  applyImportedDocxSetup({
    ...captureActiveWriterTabSetup(),
    section: { ...captureActiveWriterTabSetup().section, textDirection: "verticalRl" }
  });
  expect(captureActiveWriterTabSetup().section.textDirection).toBe("verticalRl");
});

it("R24-W1-11A: 常规 <ol> 支持重启/自定义起始值与续接，并在 Typo 与 DOCX <w:startOverride> 三端联动", async () => {
  const pageEl = document.createElement("div");
  pageEl.innerHTML = `<ol><li>第一项</li><li>第二项</li><li>第三项</li></ol>`;
  document.body.appendChild(pageEl);
  const items = pageEl.querySelectorAll("li");
  applyRestartNumberingAt(pageEl, items[1]!, 5);
  expect(items[1]?.getAttribute("data-wo-list-start-at")).toBe("5");

  const typoFlow = extractTypoFlowFromPage(pageEl);
  const secondListPara = (typoFlow[1] as Extract<TypoFlowBlock, { kind: "paragraph" }>).paragraph;
  expect(secondListPara.listMarker?.text).toContain("5");

  const docxBytes = exportWriterDocToDocxBytes(pageEl.innerHTML);
  const numZip = await decodeZipArchive(docxBytes);
  const numXml = new TextDecoder().decode(numZip.get("word/numbering.xml")!);
  expect(numXml).toContain(`<w:startOverride w:val="5"/>`);
  const reimportedList = await importDocxBytesToWriterDoc(docxBytes);
  expect(reimportedList.html).toContain(`data-wo-list-start-at="5"`);

  applyContinuePreviousList(pageEl, items[1]!);
  const continuedFlow = extractTypoFlowFromPage(pageEl);
  const restoredSecondPara = (continuedFlow[1] as Extract<TypoFlowBlock, { kind: "paragraph" }>).paragraph;
  expect(restoredSecondPara.listMarker?.text).toContain("2");
});

it("R24-W1-11B: 字数统计去重脚注与拼音、计入全角标点与扩展汉字，且 F9 刷新保护题注格式与章节号", () => {
  const wcPage = document.createElement("div");
  wcPage.innerHTML =
    `<p>你好，世界！<ruby>汉<rt>hàn</rt></ruby>𠀀<sup data-wo-footnote-ref="1" data-wo-footnote-text="这是脚注说明">[1]</sup></p>` +
    `<p>第二行文本</p>` +
    `<section class="wo-footnote-store" data-wo-footnote-store="1"><div id="wo-fn-note-1" class="wo-footnote-item" data-wo-footnote-id="1">这是脚注说明</div></section>`;
  const extractedWc = extractCleanCountTexts(wcPage);
  expect(extractedWc.bodyText).not.toContain("hàn");
  expect(extractedWc.bodyText).not.toContain("[1]");
  const metricsNoNotes = computeWordCountMetrics(extractedWc.bodyText, extractedWc.notesText, 1, false);
  const metricsWithNotes = computeWordCountMetrics(extractedWc.bodyText, extractedWc.notesText, 1, true);
  expect(metricsWithNotes.words - metricsNoNotes.words).toBe(6);
  expect(metricsNoNotes.asianChars).toBe(13);
  expect(metricsNoNotes.paragraphs).toBe(2);

  const capPage = document.createElement("div");
  capPage.innerHTML =
    `<h1>第一章 绪论</h1>` +
    `<p data-wo-caption="图">图 <span data-wo-field-code="SEQ 图" data-wo-caption-seq="1" data-wo-seq-format="cjk" data-wo-include-chap="1">1-一</span> 架构图</p>`;
  refreshAllFieldsInPage(capPage, 3, "测试文档");
  expect(capPage.querySelector("[data-wo-caption-seq]")?.textContent).toBe("1-一");
  toggleAllFieldsCodeDisplay(capPage, 3, "测试文档");
  expect(capPage.querySelector("[data-wo-caption-seq]")?.textContent).toContain("SEQ 图");
  toggleAllFieldsCodeDisplay(capPage, 3, "测试文档");
  expect(capPage.querySelector("[data-wo-caption-seq]")?.textContent).toBe("1-一");
});
