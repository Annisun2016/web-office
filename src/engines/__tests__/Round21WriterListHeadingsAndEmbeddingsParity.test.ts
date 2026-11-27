import { expect, it } from "vitest";
import {
  clearTabHistory,
  normalizeHydratedTabRecord,
  performTabRedo,
  performTabUndo,
  pushTabUndoSnapshot,
  type PerTabDocumentRecord
} from "../DocumentPersistence";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import { applyImportedDocxSetup, convertDocxEmbeddingsMapToEntries, getWriterDocxExportOptions } from "../WoWriterCanvas";
import { encodeZipStoreArchive } from "../ZipArchiveCodec";
import {
  DEFAULT_KINSOKU,
  NORMAL_DOTM_SECTION,
  NORMAL_DOTM_SETTINGS,
  NORMAL_PARAGRAPH_PROPS,
  getBodyWidthTw,
  layoutTypoParagraph,
  resolveTypoMarkerPlacement,
  type TypoLayoutEnvironment,
  type TypoParagraph,
  type TypoRunProps,
  type TypoTextMeasurer
} from "../typo";

const SAMPLE_STYLES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
  `<w:style w:type="paragraph" w:default="1" w:styleId="a"><w:name w:val="Normal"/><w:pPr><w:jc w:val="both"/></w:pPr><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr></w:style>` +
  `<w:style w:type="paragraph" w:customStyle="1" w:styleId="ab"><w:name w:val="正文一级标题"/><w:basedOn w:val="a"/><w:pPr><w:ind w:firstLineChars="200" w:firstLine="640"/><w:jc w:val="left"/></w:pPr><w:rPr><w:rFonts w:eastAsia="仿宋"/><w:b/><w:color w:val="0D1239"/><w:sz w:val="32"/></w:rPr></w:style>` +
  `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="a"/><w:pPr><w:outlineLvl w:val="1"/><w:spacing w:before="200" w:after="100"/></w:pPr><w:rPr><w:b/><w:color w:val="1E40AF"/><w:sz w:val="32"/></w:rPr></w:style>` +
  `</w:styles>`;

const SAMPLE_NUMBERING_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
  `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>` +
  `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="japaneseCounting"/><w:lvlText w:val="%1、"/><w:pPr><w:ind w:left="1363" w:hanging="720"/></w:pPr></w:lvl>` +
  `<w:lvl w:ilvl="1"><w:start w:val="1"/><w:isLgl/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/><w:pPr><w:ind w:left="1680" w:hanging="480"/></w:pPr></w:lvl>` +
  `</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

const SAMPLE_DOCUMENT_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
  `<w:p><w:pPr><w:pStyle w:val="ab"/></w:pPr><w:r><w:t>一、会议背景</w:t></w:r></w:p>` +
  `<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>国家选择界面优化</w:t></w:r></w:p>` +
  `<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>增加搜索栏与区域分组</w:t></w:r></w:p>` +
  `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`;

function buildMinimalCustomStyleAndListDocxBytes(): Uint8Array {
  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`;
  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const docRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `<Relationship Id="rIdNum" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>`;
  const encoder = new TextEncoder();
  return encodeZipStoreArchive([
    { fileName: "[Content_Types].xml", content: encoder.encode(contentTypes) },
    { fileName: "_rels/.rels", content: encoder.encode(rootRels) },
    { fileName: "word/_rels/document.xml.rels", content: encoder.encode(docRels) },
    { fileName: "word/styles.xml", content: encoder.encode(SAMPLE_STYLES_XML) },
    { fileName: "word/numbering.xml", content: encoder.encode(SAMPLE_NUMBERING_XML) },
    { fileName: "word/document.xml", content: encoder.encode(SAMPLE_DOCUMENT_XML) },
    { fileName: "word/embeddings/oleObject1.bin", content: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1]) }
  ]);
}

function createSyntheticTypoMeasurer(): TypoTextMeasurer {
  return {
    measureAdvanceTw(text: string, _face, fontSizeTw: number): number {
      let total = 0;
      for (const ch of Array.from(text)) {
        total += ch.charCodeAt(0) > 0x7f ? fontSizeTw : Math.round(fontSizeTw * 0.55);
      }
      return total;
    },
    measureExtentsTw(_face, fontSizeTw: number) {
      return { ascentTw: Math.round(fontSizeTw * 0.8), descentTw: Math.round(fontSizeTw * 0.2) };
    },
    measureLayoutExtentsTw(_face, fontSizeTw: number) {
      return { ascentTw: Math.round(fontSizeTw * 0.8), descentTw: Math.round(fontSizeTw * 0.2), isCjkFont: true };
    }
  };
}

function createTestTypoEnv(measurer: TypoTextMeasurer): TypoLayoutEnvironment {
  return {
    section: NORMAL_DOTM_SECTION,
    settings: NORMAL_DOTM_SETTINGS,
    kinsokuRules: DEFAULT_KINSOKU,
    measurer,
    columnWidthTw: getBodyWidthTw(NORMAL_DOTM_SECTION)
  };
}

it("Round 21: preserves Map embeddings and Uint8Array payloads across undo/redo and plain-object fallbacks", async () => {
  const tabId = "tab-r21-embeddings";
  clearTabHistory(tabId);
  const imported = await importDocxBytesToWriterDoc(buildMinimalCustomStyleAndListDocxBytes());
  const initialRec: PerTabDocumentRecord = { tabId, writerHtml: imported.html, writerSetup: imported };
  pushTabUndoSnapshot(tabId, initialRec);
  const editedRec: PerTabDocumentRecord = { tabId, writerHtml: `${imported.html}<p>新增意见</p>`, writerSetup: imported };
  const undone = performTabUndo(tabId, editedRec);
  expect(undone?.writerSetup?.embeddings).toBeInstanceOf(Map);
  expect(undone?.writerSetup?.embeddings?.get("word/embeddings/oleObject1.bin")).toBeInstanceOf(Uint8Array);
  applyImportedDocxSetup(undone!.writerSetup!);
  const exportOpts = getWriterDocxExportOptions();
  expect(exportOpts.embeddings).toHaveLength(1);
  expect(exportOpts.embeddings?.[0]?.bytes).toEqual(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1]));
  const redone = performTabRedo(tabId, undone!);
  expect(redone?.writerSetup?.embeddings).toBeInstanceOf(Map);
  const degradedPlainObj = JSON.parse(JSON.stringify(initialRec)) as PerTabDocumentRecord;
  expect(() => convertDocxEmbeddingsMapToEntries(degradedPlainObj.writerSetup?.embeddings)).not.toThrow();
  const normalized = normalizeHydratedTabRecord(degradedPlainObj);
  const exportedBytes = exportWriterDocToDocxBytes(normalized.writerHtml ?? "<p></p>", {
    embeddings: convertDocxEmbeddingsMapToEntries(normalized.writerSetup?.embeddings)
  });
  expect(exportedBytes.byteLength).toBeGreaterThan(100);
});

it("Round 21: imports custom Chinese heading styles, character indents, and numbered list headings with full fidelity", async () => {
  const imported = await importDocxBytesToWriterDoc(buildMinimalCustomStyleAndListDocxBytes());
  expect(imported.html).toContain("font-family:'仿宋',sans-serif");
  expect(imported.html).toContain("font-weight:700");
  expect(imported.html).toContain("font-size:16pt");
  expect(imported.html).toContain("text-indent:32pt");
  expect(imported.html).toContain('data-wo-orig-tag="h2"');
  expect(imported.html).toContain('data-wo-list-marker="一、"');
  expect(imported.html).toContain('data-wo-list-marker="1.1"');
});

it("Round 21: prevents list markers and wide outline numbers from colliding with list heading text", () => {
  const measurer = createSyntheticTypoMeasurer();
  const headingRunProps: TypoRunProps = {
    eastAsiaFont: "SimSun",
    asciiFont: "Calibri",
    fontSizeHalfPt: 36,
    bold: true,
    italic: false,
    color: "#1f2329"
  };
  const env = createTestTypoEnv(measurer);
  const cases: ReadonlyArray<{ indLeftTw: number; indFirstLineTw: number; isInside: boolean; text: string; numberPositionTw?: number }> = [
    { indLeftTw: 0, indFirstLineTw: 0, isInside: false, text: "•" },
    { indLeftTw: 420, indFirstLineTw: -420, isInside: false, text: "（十二）", numberPositionTw: 0 },
    { indLeftTw: 360, indFirstLineTw: 0, isInside: false, text: "1.2.3.4", numberPositionTw: 0 },
    { indLeftTw: 0, indFirstLineTw: -360, isInside: true, text: "第1章" }
  ];
  for (const item of cases) {
    const para: TypoParagraph = {
      runs: [{ text: "多级列表标题排版对齐校验", props: headingRunProps }],
      props: { ...NORMAL_PARAGRAPH_PROPS, indLeftTw: item.indLeftTw, indFirstLineTw: item.indFirstLineTw },
      markProps: headingRunProps,
      listMarker: { text: item.text, props: headingRunProps, isInside: item.isInside, numberPositionTw: item.numberPositionTw }
    };
    const laidOut = layoutTypoParagraph(para, env);
    const placement = resolveTypoMarkerPlacement(para.listMarker!, item.indLeftTw, item.indFirstLineTw, measurer);
    expect(laidOut.lines[0]!.leftTw).toBeGreaterThan(placement.markerLeftTw + placement.widthTw);
  }
});
