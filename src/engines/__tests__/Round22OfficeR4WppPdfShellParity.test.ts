import { describe, expect, it } from "vitest";
import {
  clearTabHistory,
  getTabHistoryByteUsage,
  normalizeHydratedTabRecord,
  patchTabHistoryForRemotePdfStrokes,
  patchTabHistoryForRemoteWppSlides,
  patchTabHistoryForRemoteWriterHtml,
  performTabUndo,
  pushTabUndoSnapshot,
  splitTopLevelHtmlBlocks,
  type PerTabDocumentRecord
} from "../DocumentPersistence";
import {
  addPdfFreeTextAnnotation,
  applyCommandToPdfZoom,
  capturePdfTabSnapshot,
  clearPdfDocumentStore,
  exportAnnotatedPdfBytes,
  getPdfEbookFontMode,
  getPdfTabSessionEpoch,
  highlightPdfBodyHtml,
  loadExtractedPdfPagesIntoStore,
  mapClientToRotatedCanvasPt,
  renderPdfReaderCanvas,
  restorePdfTabSnapshot,
  serializeCompressedPdf14Bytes,
  type PdfRichStrokeRecord
} from "../PdfReaderCanvas";
import {
  PDF_CANVAS_HEIGHT_PX,
  PDF_CANVAS_WIDTH_PX,
  exportIncrementalAnnotatedPdfBytes,
  type PdfPageModel
} from "../PdfAdvancedToolsEngine";
import {
  inspectPdfForIncrementalSave,
  resolveEffectiveOrigPageBox,
  unfilterPngPredictorBytes
} from "../PdfIncrementalXrefAndMatrixCodec";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import { parsePptxSrcRectCropPct } from "../PptxThemeAndMasterCodec";
import { extractRealPdfPagesFromBinary } from "../WoContentRecognizeAndPdfStream";
import {
  applyCommandToWppSlides,
  enterWppLayerTextEditing,
  getEditingWppLayerId,
  getWppCustomShows,
  getWppSlideMasterConfig,
  renderWppPresentationCanvas,
  restoreWppTabUiState,
  selectWppStageLayers,
  setWppSlideMasterConfig,
  type WppSlideData
} from "../WppPresentationCanvas";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";

function buildRotatedCropBoxSamplePdfBytes(): Uint8Array {
  const enc = new TextEncoder();
  const streamTxt = "BT /F1 12 Tf 72 720 Td (Rotated Original Page) Tj ET";
  const objs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 595 842] >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /CropBox [20 30 615 872] /Rotate 90 /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${streamTxt.length} >> stream\n${streamTxt}\nendstream endobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n"
  ];
  let cursor = "%PDF-1.4\n".length;
  const offs = objs.map((item) => {
    const start = cursor;
    cursor += item.length;
    return start;
  });
  const xrefRows = offs.map((off) => `${String(off).padStart(10, "0")} 00000 n \n`).join("");
  const tail = `xref\n0 6\n0000000000 65535 f \n${xrefRows}trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${cursor}\n%%EOF\n`;
  return enc.encode(`%PDF-1.4\n${objs.join("")}${tail}`);
}

function applyPngUpFilterRows(raw: Uint8Array, columns: number): Uint8Array {
  const rows = Math.floor(raw.length / columns);
  const out = new Uint8Array(rows * (columns + 1));
  for (let rowIdx = 0; rowIdx < rows; rowIdx += 1) {
    out[rowIdx * (columns + 1)] = 2;
    for (let colIdx = 0; colIdx < columns; colIdx += 1) {
      const cur = raw[rowIdx * columns + colIdx] ?? 0;
      const up = rowIdx > 0 ? (raw[(rowIdx - 1) * columns + colIdx] ?? 0) : 0;
      out[rowIdx * (columns + 1) + 1 + colIdx] = (cur - up) & 0xff;
    }
  }
  return out;
}

function concatByteParts(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, item) => sum + item.length, 0);
  const full = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    full.set(part, pos);
    pos += part.length;
  }
  return full;
}

function encodeStoredZlibBlock(payload: Uint8Array): Uint8Array {
  const len = payload.byteLength;
  const nlen = (~len) & 0xffff;
  const out = new Uint8Array(7 + len);
  out[0] = 0x78;
  out[1] = 0x01;
  out[2] = 0x01;
  out[3] = len & 0xff;
  out[4] = (len >>> 8) & 0xff;
  out[5] = nlen & 0xff;
  out[6] = (nlen >>> 8) & 0xff;
  out.set(payload, 7);
  return out;
}

function buildFlatePredictorXrefAndTreePdfBytes(): Uint8Array {
  const enc = new TextEncoder();
  const obj1 = "<< /Type /Catalog /Pages 2 0 R >> ";
  const obj2 = "<< /Type /Pages /Kids [4 0 R 3 0 R] /Count 2 /Rotate 90 >> ";
  const obj3 = "<< /Type /Page /Parent 2 0 R /MediaBox [.5 .5 595.5 842.5] /Contents 5 0 R >> ";
  const obj4 = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R >>";
  const hdr = `1 0 2 ${obj1.length} 3 ${obj1.length + obj2.length} 4 ${obj1.length + obj2.length + obj3.length} `;
  const stmCompressed = encodeStoredZlibBlock(enc.encode(`${hdr}${obj1}${obj2}${obj3}${obj4}`));
  const headerBytes = enc.encode("%PDF-1.6\n");
  const s5Body = enc.encode("5 0 obj << /Length 21 >> stream\nBT (Tree Page) Tj ET\nendstream\nendobj\n");
  const s6Body = enc.encode(`6 0 obj ${stmCompressed.byteLength} endobj\n`);
  const s7Head = enc.encode(`7 0 obj % object stream comment\n<< /Type /ObjStm /N 4 /First ${hdr.length} /Filter /FlateDecode /Length 6 0 R >>\nstream\n`);
  const s7Foot = enc.encode("\nendstream\nendobj\n");
  const s8Body = enc.encode("8 0 obj << /Title (DemoInfo) >> endobj\n");
  const off5 = headerBytes.length;
  const off6 = off5 + s5Body.length;
  const off7 = off6 + s6Body.length;
  const off8 = off7 + s7Head.length + stmCompressed.length + s7Foot.length;
  const off9 = off8 + s8Body.length;
  const rows = [
    [0, 0, 0, 255], [2, 0, 7, 0], [2, 0, 7, 1], [2, 0, 7, 2], [2, 0, 7, 3],
    [1, (off5 >> 8) & 0xff, off5 & 0xff, 0], [1, (off6 >> 8) & 0xff, off6 & 0xff, 0],
    [1, (off7 >> 8) & 0xff, off7 & 0xff, 0], [1, (off8 >> 8) & 0xff, off8 & 0xff, 0],
    [1, (off9 >> 8) & 0xff, off9 & 0xff, 0], [99, 0, 99, 0]
  ];
  const flateXref = encodeStoredZlibBlock(applyPngUpFilterRows(Uint8Array.from(rows.flat()), 4));
  const s9Head = enc.encode(
    `9 0 obj << /Type /XRef /Size 11 /Root 1 0 R /Info 8 0 R /ID [<AABB><CCDD>] /W [1 2 1] /Filter [/FlateDecode] /DecodeParms [<< /Predictor 12 /Columns 4 >>] /Length ${flateXref.length} >>\nstream\n`
  );
  const s9Foot = enc.encode(`\nendstream\nendobj\nstartxref\n${off9}\n%%EOF\n`);
  return concatByteParts([headerBytes, s5Body, s6Body, s7Head, stmCompressed, s7Foot, s8Body, s9Head, flateXref, s9Foot]);
}

function buildOffice12700EmuThemePptxArchive(): Uint8Array {
  const enc = new TextEncoder();
  const presXml = `<?xml version="1.0"?><p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cy="6858000" cx="12192000"/></p:presentation>`;
  const presRels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>`;
  const masterRels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdTheme2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme2.xml"/></Relationships>`;
  const themeXml = `<?xml version="1.0"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:srgbClr val="112233"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="223344"/></a:dk2><a:lt2><a:srgbClr val="F3F4F6"/></a:lt2><a:accent1><a:srgbClr val="4080FF"/></a:accent1></a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface="微软雅黑"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface="微软雅黑"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;
  const masterXml = `<?xml version="1.0"?><p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg2"/></a:solidFill></p:bgPr></p:bg><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off y="635000" x="1270000"/><a:ext cy="1270000" cx="9652000"/></a:xfrm></p:spPr></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="ObjPh"/><p:cNvSpPr/><p:nvPr><p:ph type="obj" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="1270000" y="2000000"/><a:ext cx="8000000" cy="3000000"/></a:xfrm></p:spPr><p:txBody><a:lstStyle><a:lvl1pPr><a:defRPr sz="2200"/></a:lvl1pPr></a:lstStyle></p:txBody></p:sp></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1"/></p:sldMaster>`;
  const layoutXml = `<?xml version="1.0"?><p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:sldLayout>`;
  const layoutRels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="../slideMasters/slideMaster1.xml"/></Relationships>`;
  const slideRels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rIdPic1" Target="../media/image1.png"/></Relationships>`;
  const freeSp = `<p:sp><p:nvSpPr><p:cNvPr id="10" name="HeroBanner"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off y="2540000" x="1270000"/><a:ext cy="1270000" cx="3810000"/></a:xfrm><a:prstGeom prst="roundRect"/><a:solidFill><a:schemeClr val="accent1"><a:tint val="50000"/></a:schemeClr></a:solidFill></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:rPr><a:t>First Free Shape</a:t></a:r></a:p></p:txBody></p:sp>`;
  const titlePh = `<p:sp><p:nvSpPr><p:cNvPr id="11" name="SlideTitle"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:rPr><a:latin typeface="+mj-lt"/></a:rPr><a:t>Office Master Title</a:t></a:r></a:p></p:txBody></p:sp>`;
  const untypedIdxPh = `<p:sp><p:nvSpPr><p:cNvPr id="13" name="ContentBox"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>Bullet One</a:t></a:r></a:p><a:p><a:r><a:t>Bullet Two</a:t></a:r></a:p></p:txBody></p:sp>`;
  const footerPh = `<p:sp><p:nvSpPr><p:cNvPr id="14" name="FooterPlaceholder"/><p:cNvSpPr/><p:nvPr><p:ph type="ftr" idx="10"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>Confidential Footer</a:t></a:r></a:p></p:txBody></p:sp>`;
  const croppedPic = `<p:pic><p:nvPicPr><p:cNvPr id="12" name="Pic1"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdPic1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:srcRect l="-10000" t="20000" r="15000" b="5000"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="6350000" y="2540000"/><a:ext cx="2540000" cy="1905000"/></a:xfrm></p:spPr></p:pic>`;
  const slideXml = `<?xml version="1.0"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>${freeSp}${titlePh}${untypedIdxPh}${footerPh}${croppedPic}</p:spTree></p:cSld></p:sld>`;
  return encodeZipStoreArchive([
    { fileName: "ppt/presentation.xml", content: enc.encode(presXml) },
    { fileName: "ppt/_rels/presentation.xml.rels", content: enc.encode(presRels) },
    { fileName: "ppt/theme/theme2.xml", content: enc.encode(themeXml) },
    { fileName: "ppt/slideMasters/slideMaster1.xml", content: enc.encode(masterXml) },
    { fileName: "ppt/slideMasters/_rels/slideMaster1.xml.rels", content: enc.encode(masterRels) },
    { fileName: "ppt/slideLayouts/slideLayout1.xml", content: enc.encode(layoutXml) },
    { fileName: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", content: enc.encode(layoutRels) },
    { fileName: "ppt/slides/slide1.xml", content: enc.encode(slideXml) },
    { fileName: "ppt/slides/_rels/slide1.xml.rels", content: enc.encode(slideRels) },
    { fileName: "ppt/media/image1.png", content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) }
  ]);
}

async function verifyPdfRotationMouseApiAndMatrix(): Promise<void> {
  clearPdfDocumentStore();
  const origBytes = buildRotatedCropBoxSamplePdfBytes();
  const extracted = await extractRealPdfPagesFromBinary(origBytes, "rot90.pdf");
  expect(extracted[0]?.rotationDeg).toBe(90);
  loadExtractedPdfPagesIntoStore(extracted);
  const sidewaysCanvas = {
    width: PDF_CANVAS_HEIGHT_PX,
    height: PDF_CANVAS_WIDTH_PX,
    clientWidth: 1123,
    clientHeight: 794,
    getBoundingClientRect: () => ({ left: 100, top: 50, width: 1123, height: 794 })
  } as unknown as HTMLCanvasElement;
  const uprightPt = mapClientToRotatedCanvasPt(
    { clientX: 100 + 0.2 * 1123, clientY: 50 + 0.3 * 794, offsetX: 0, offsetY: 0 },
    sidewaysCanvas,
    0
  );
  expect([Math.round(uprightPt.x), Math.round(uprightPt.y)]).toEqual([Math.round(0.2 * PDF_CANVAS_HEIGHT_PX), Math.round(0.3 * PDF_CANVAS_WIDTH_PX)]);
  const createdAnnot = addPdfFreeTextAnnotation(0, 0.2, 0.3, "Approval Note");
  expect([createdAnnot?.basisSideways, createdAnnot?.points[0]?.x, createdAnnot?.points[0]?.y]).toEqual([true, 225, 238]);
  if (typeof document !== "undefined") {
    const readerDom = renderPdfReaderCanvas(100);
    const annotEl = readerDom.querySelector<HTMLCanvasElement>(".pdf-annot-overlay-canvas")!;
    expect([annotEl.width, annotEl.height]).toEqual([1123, 794]);
  }
  const exportedNoExtraRot = new TextDecoder("latin1").decode(exportAnnotatedPdfBytes(origBytes));
  expect(exportedNoExtraRot).toContain("/Rotate 90");
  expect(exportedNoExtraRot).toContain("0 1 -1 0 615 30 cm");
  applyCommandToPdfZoom(100, "clockwise");
  expect([createdAnnot?.basisSideways, createdAnnot?.points[0]?.x, createdAnnot?.points[0]?.y]).toEqual([undefined, 794 - 238, 225]);
  const exportedPlus90 = new TextDecoder("latin1").decode(exportAnnotatedPdfBytes(origBytes));
  expect(exportedPlus90).toContain("/Rotate 180");
  expect(exportedPlus90).toContain("-1 0 0 -1 615 872 cm");
}

function verifyPdfRichTextCompactGraffitiAndEntitySearch(): void {
  const richTextStroke: PdfRichStrokeRecord = {
    tool: "freetext",
    points: [{ x: 80, y: 100 }],
    freeText: "Styled FreeText",
    opacity: 0.65,
    fillColorHex: "#fef08a",
    borderColorHex: "#dc2626",
    borderStyle: "dashed"
  };
  const inkStroke: PdfRichStrokeRecord = {
    tool: "graffiti",
    points: [{ x: 40, y: 50 }, { x: 120, y: 160 }, { x: 200, y: 90 }]
  };
  const pageModel: PdfPageModel = {
    sourcePageIndex: 0,
    pageTitle: "P1",
    bodyHtml: "<p>a &lt; b &amp; c</p>",
    plainParagraphs: ["a < b & c"],
    tableRows: [],
    strokes: [richTextStroke, inkStroke]
  };
  const incLatin = new TextDecoder("latin1").decode(
    exportIncrementalAnnotatedPdfBytes(buildRotatedCropBoxSamplePdfBytes(), [pageModel], 0, "")
  );
  expect(incLatin).toContain("/WoGSa65");
  expect(incLatin).toContain("[6 4] 0 d");
  expect(incLatin).toContain("re B");
  const compactLatin = new TextDecoder("latin1").decode(serializeCompressedPdf14Bytes([pageModel], 0).compactBytes);
  expect(compactLatin).toContain(" l ");
  expect(compactLatin).not.toContain("0067007200610066");
  const highlightedLt = highlightPdfBodyHtml("<p>x &lt; y &amp; lt_token</p>", "lt");
  expect(highlightedLt).toContain("x &lt; y &amp; ");
  expect(highlightedLt).toContain('<mark class="wo-pdf-find-mark"');
}

async function verifyPdf15FlatePredictorTreeAndUndoBypass(): Promise<void> {
  const rawRowData = new Uint8Array([10, 20, 30, 40, 15, 25, 35, 45]);
  const filtered = applyPngUpFilterRows(rawRowData, 4);
  expect(Array.from(unfilterPngPredictorBytes(filtered, 12, 4))).toEqual(Array.from(rawRowData));

  const pdf15Bytes = buildFlatePredictorXrefAndTreePdfBytes();
  const tail = inspectPdfForIncrementalSave(pdf15Bytes);
  expect(tail).not.toBeNull();
  expect(tail!.pageObjects.map((pgObj) => pgObj.objId)).toEqual([4, 3]);
  expect(resolveEffectiveOrigPageBox(tail!.pageObjects[1]!.dictInner, tail!.objDictById)).toEqual([0.5, 0.5, 595.5, 842.5]);
  const extracted = await extractRealPdfPagesFromBinary(pdf15Bytes, "tree.pdf");
  expect([extracted.length, extracted[0]?.rotationDeg]).toEqual([2, 90]);

  const pageA: PdfPageModel = { sourcePageIndex: 0, pageTitle: "P1", bodyHtml: "", plainParagraphs: [], tableRows: [], strokes: [] };
  const pageB: PdfPageModel = { sourcePageIndex: 1, pageTitle: "P2", bodyHtml: "", plainParagraphs: [], tableRows: [], strokes: [] };
  const incOut = new TextDecoder("latin1").decode(exportIncrementalAnnotatedPdfBytes(pdf15Bytes, [pageA, pageB], 0, ""));
  expect(incOut).toContain("/Info 8 0 R");
  expect(incOut).toContain("/ID [<AABB><CCDD>]");

  const bigPdf = new Uint8Array(2 * 1024 * 1024);
  bigPdf[0] = 0x25;
  clearTabHistory("big-pdf-tab");
  for (let step = 0; step < 15; step += 1) {
    pushTabUndoSnapshot("big-pdf-tab", {
      tabId: "big-pdf-tab",
      pdfZoom: 100 + step,
      rawPdfBytes: bigPdf
    });
  }
  expect(getTabHistoryByteUsage("big-pdf-tab")).toBeLessThan(128 * 1024);
  const restored = performTabUndo("big-pdf-tab", { tabId: "big-pdf-tab", pdfZoom: 200 });
  expect(restored?.rawPdfBytes?.byteLength).toBe(bigPdf.byteLength);
}

async function verifyPptx43And169StageVisualsAndCropReset(slides: WppSlideData[]): Promise<void> {
  setWppSlideMasterConfig({ aspectRatio: "4:3" });
  const deck43: WppSlideData[] = [{
    slideId: "s43",
    headline: "4:3 Deck",
    subtitle: "",
    bullets: [],
    speakerNotes: "",
    stageLayers: [{ layerId: "b43", layerKind: "shape", leftPx: 360, topPx: 270, widthPx: 180, heightPx: 90, textContent: "Half" }]
  }];
  const round43 = await importPptxBytesToWppSlides(exportWppSlidesToPptxBytes(deck43));
  expect([getWppSlideMasterConfig().aspectRatio, round43[0]?.stageLayers?.[0]?.leftPx, round43[0]?.stageLayers?.[0]?.widthPx]).toEqual(["4:3", 360, 180]);
  if (typeof document !== "undefined") {
    const dom43 = renderWppPresentationCanvas(deck43, 0, () => undefined);
    const stage43 = dom43.querySelector<HTMLElement>(".wpp-slide-canvas")!;
    expect([stage43.style.width, stage43.style.height]).toEqual(["720px", "540px"]);
    setWppSlideMasterConfig({ aspectRatio: "16:9" });
    const dom169 = renderWppPresentationCanvas(slides, 0, () => undefined);
    const stage169 = dom169.querySelector<HTMLElement>(".wpp-slide-canvas")!;
    expect([stage169.style.width, stage169.style.height]).toEqual(["960px", "540px"]);
    expect(dom169.querySelector('[data-wpp-crop-wrap="1"]')).not.toBeNull();
    const picEl = dom169.querySelectorAll<HTMLElement>(".wpp-free-layer")[1]!;
    expect(picEl.style.padding === "0px" || picEl.style.padding === "0").toBe(true);
    expect(picEl.style.border).not.toContain("3662ec");
  }
  selectWppStageLayers([slides[0]!.stageLayers![2]!.layerId]);
  applyCommandToWppSlides(slides, 0, "ResetPictureInPictureToolTab");
  expect(slides[0]!.stageLayers![2]!.cropInsetsPct).toBeUndefined();
}

async function verifyPptxSldSz43AndWidescreenMasterAndNonAdjacentGroup(): Promise<void> {
  const slides = await importPptxBytesToWppSlides(buildOffice12700EmuThemePptxArchive());
  const masterAfterOffice = getWppSlideMasterConfig();
  expect([masterAfterOffice.themeBgColor, masterAfterOffice.sldCxEmu, masterAfterOffice.sldCyEmu]).toEqual(["#f3f4f6", 12192000, 6858000]);
  const first = slides[0]!;
  expect([first.headline, first.themeBgColor, first.fontFamily]).toEqual(["Office Master Title", undefined, "微软雅黑"]);
  expect(first.bullets).toEqual(["Bullet One", "Bullet Two"]);
  const layers = first.stageLayers ?? [];
  expect([layers.length, layers[0]?.leftPx, layers[0]?.widthPx, layers[0]?.fontSizePt]).toEqual([2, 100, 300, 18]);
  expect(layers[1]?.cropInsetsPct).toEqual({ left: -10, top: 20, right: 15, bottom: 5 });
  expect(parsePptxSrcRectCropPct('<a:srcRect l="60000" r="60000" t="0" b="0"/>')!.left + parsePptxSrcRectCropPct('<a:srcRect l="60000" r="60000" t="0" b="0"/>')!.right).toBeLessThan(98);

  layers[0]!.groupId = "grp_split";
  layers.splice(1, 0, { layerId: "ungrouped-mid", layerKind: "shape", leftPx: 200, topPx: 120, widthPx: 90, heightPx: 40, textContent: "Mid" });
  layers[2]!.groupId = "grp_split";
  const exportedOfficeZip = await decodeZipArchive(exportWppSlidesToPptxBytes(slides));
  const presOfficeXml = new TextDecoder().decode(exportedOfficeZip.get("ppt/presentation.xml")!);
  const slideOfficeXml = new TextDecoder().decode(exportedOfficeZip.get("ppt/slides/slide1.xml")!);
  expect(presOfficeXml).toContain('<p:sldSz cx="12192000" cy="6858000"/>');
  expect((slideOfficeXml.match(/<p:grpSp>/g) ?? []).length).toBe(1);
  expect(slideOfficeXml).toContain('<a:srcRect l="-10000" t="20000" r="15000" b="5000"/>');
  await verifyPptx43And169StageVisualsAndCropReset(slides);
}

function verifyWppGroupGuardAndMultiSelectBatchProps(): void {
  restoreWppTabUiState("normal", 100);
  const slide: WppSlideData = {
    slideId: "s1", headline: "Align", subtitle: "", bullets: [], speakerNotes: "",
    stageLayers: [
      { layerId: "g1", layerKind: "shape", leftPx: 100, topPx: 100, widthPx: 80, heightPx: 40, fontSizePt: 14, isBold: false },
      { layerId: "g2", layerKind: "shape", leftPx: 260, topPx: 140, widthPx: 80, heightPx: 40, fontSizePt: 14, isBold: false },
      { layerId: "g3", layerKind: "shape", leftPx: 400, topPx: 180, widthPx: 80, heightPx: 40, fontSizePt: 14, isBold: false }
    ]
  };
  selectWppStageLayers(["g1"]);
  applyCommandToWppSlides([slide], 0, "Group");
  expect(slide.stageLayers!.every((ly) => ly.groupId === undefined)).toBe(true);

  selectWppStageLayers(["g1", "g3"]);
  applyCommandToWppSlides([slide], 0, "Group");
  expect(Boolean(slide.stageLayers![0]!.groupId) && slide.stageLayers![0]!.groupId === slide.stageLayers![1]!.groupId).toBe(true);
  expect(slide.stageLayers![2]!.layerId).toBe("g2");

  selectWppStageLayers(["g1", "g2"]);
  for (const [cmd, arg] of [["FontName", "KaiTi"], ["Strikeout", ""], ["TextShadow", ""], ["IncreaseFontSize", ""], ["IncreaseIndent", ""], ["rCenter", ""]] as const) {
    applyCommandToWppSlides([slide], 0, cmd, arg || undefined);
  }
  for (const ly of slide.stageLayers!) {
    expect([ly.fontFamily, ly.isStrikethrough, ly.hasTextShadow, ly.fontSizePt, ly.indentLevel, ly.textAlign]).toEqual(["KaiTi", true, true, 16, 1, "center"]);
  }
  enterWppLayerTextEditing("g1");
  expect(getEditingWppLayerId()).toBe("g1");
  selectWppStageLayers([]);
  expect(getEditingWppLayerId()).toBe("");
}

function verifyCollabLcsOrderedMergeAndHtmlSplit(): void {
  expect(splitTopLevelHtmlBlocks('<p data-expr="a > b">Alpha</p><p><br></p>')).toEqual(['<p data-expr="a > b">Alpha</p>', "<p><br></p>"]);
  const lcsTab = "collab-tab-lcs-order";
  clearTabHistory(lcsTab);
  pushTabUndoSnapshot(lcsTab, {
    tabId: lcsTab,
    writerHtml: "<p>Head</p><p><br></p><p>Body</p>",
    wppSlides: [{ slideId: "s1", headline: "Base 1", subtitle: "", bullets: [], speakerNotes: "" }]
  });
  patchTabHistoryForRemoteWriterHtml(
    lcsTab,
    "<p>Head</p><p><br></p><p>Body</p><p>Local</p>",
    "<p>Pre</p><p><br></p><p>Mid</p><p>Body</p><p>Local</p><p><br></p><p>Tail</p>"
  );
  patchTabHistoryForRemoteWppSlides(
    lcsTab,
    [{ slideId: "s1", headline: "Local 1", subtitle: "", bullets: [], speakerNotes: "" }],
    [
      { slideId: "s0", headline: "Remote Head", subtitle: "", bullets: [], speakerNotes: "" },
      { slideId: "s1", headline: "Local 1", subtitle: "", bullets: [], speakerNotes: "" }
    ]
  );
  const lcsUndone = performTabUndo(lcsTab, { tabId: lcsTab, writerHtml: "<p>Cur</p>", wppSlides: [] });
  expect(lcsUndone?.writerHtml).toBe("<p>Pre</p><p><br></p><p>Mid</p><p>Body</p><p><br></p><p>Tail</p>");
  expect(lcsUndone?.wppSlides?.map((sld) => [sld.slideId, sld.headline])).toEqual([["s0", "Remote Head"], ["s1", "Base 1"]]);
}

function verifyCollabUndoDeltaPreservesRemoteEdits(): void {
  const tabId = "collab-tab-r4-delta";
  clearTabHistory(tabId);
  const emptyPdfJson = JSON.stringify([{ pageTitle: "P1", bodyHtml: "", plainParagraphs: [], tableRows: [], strokes: [] }]);
  const h0Record: PerTabDocumentRecord = {
    tabId, writerHtml: "<p>Intro</p>",
    wppSlides: [{ slideId: "s1", headline: "Title H0", subtitle: "", bullets: [], speakerNotes: "" }, { slideId: "s2", headline: "Peer H0", subtitle: "", bullets: [], speakerNotes: "" }],
    pdfState: { activePageIdx: 0, rotationDeg: 0, pagesJson: emptyPdfJson },
    rawPdfBytes: new Uint8Array([0x25, 0x50, 0x44, 0x46])
  };
  pushTabUndoSnapshot(tabId, h0Record);
  const localStroke = { tool: "rect", points: [{ x: 10, y: 10 }, { x: 50, y: 50 }] };
  const remoteStroke = { tool: "stamp", points: [{ x: 120, y: 160 }], labelText: "PEER" };
  const h1Slides: WppSlideData[] = [
    { slideId: "s1", headline: "Title Local H1", subtitle: "", bullets: [], speakerNotes: "", stageLayers: [{ layerId: "ly-local", layerKind: "shape", leftPx: 20, topPx: 20, widthPx: 100, heightPx: 40 }] },
    { slideId: "s2", headline: "Peer H0", subtitle: "", bullets: [], speakerNotes: "" }
  ];
  const h2Slides: WppSlideData[] = [
    { ...h1Slides[0]!, stageLayers: [...h1Slides[0]!.stageLayers!, { layerId: "ly-remote", layerKind: "textbox", leftPx: 200, topPx: 80, widthPx: 120, heightPx: 40, textContent: "Peer Box" }] },
    { slideId: "s2", headline: "Peer Remote H2", subtitle: "", bullets: [], speakerNotes: "" }
  ];
  patchTabHistoryForRemoteWriterHtml(tabId, "<p>Intro</p><p>Local Draft</p>", "<p>Intro</p><p>Local Draft</p><p>Remote Added</p>");
  patchTabHistoryForRemotePdfStrokes(tabId, [[localStroke]], [[localStroke, remoteStroke]]);
  patchTabHistoryForRemoteWppSlides(tabId, h1Slides, h2Slides);

  const curPagesJson = JSON.stringify([{ pageTitle: "P1", bodyHtml: "", plainParagraphs: [], tableRows: [], strokes: [localStroke, remoteStroke] }]);
  const undone = performTabUndo(tabId, {
    ...h0Record, writerHtml: "<p>Intro</p><p>Local Draft</p><p>Remote Added</p>", wppSlides: h2Slides,
    pdfState: { activePageIdx: 0, rotationDeg: 0, pagesJson: curPagesJson }
  });
  expect(undone?.writerHtml).toBe("<p>Intro</p><p>Remote Added</p>");
  expect([undone?.wppSlides?.[0]?.headline, undone?.wppSlides?.[1]?.headline]).toEqual(["Title H0", "Peer Remote H2"]);
  expect(undone?.wppSlides?.[0]?.stageLayers?.map((ly) => ly.layerId)).toEqual(["ly-remote"]);
  const undonePdfPages = JSON.parse(undone!.pdfState!.pagesJson!) as Array<{ strokes: Array<{ tool: string }> }>;
  expect(undonePdfPages[0]!.strokes.map((st) => st.tool)).toEqual(["stamp"]);
  verifyCollabLcsOrderedMergeAndHtmlSplit();
}

async function verifyTabMasterCustomShowsAnd43ImportIsolation(): Promise<void> {
  restoreWppTabUiState("normal", 100);
  applyCommandToWppSlides([{ slideId: "a1", headline: "A", subtitle: "", bullets: [], speakerNotes: "" }], 0, "CustomShows");
  const tabAMasterJson = JSON.stringify(getWppSlideMasterConfig());
  expect(getWppCustomShows().length).toBe(1);

  setWppSlideMasterConfig({ aspectRatio: "4:3" });
  const bytes43 = exportWppSlidesToPptxBytes([{ slideId: "p43", headline: "4:3", subtitle: "", bullets: [], speakerNotes: "" }]);
  restoreWppTabUiState("normal", 100, JSON.stringify({ aspectRatio: "16:9" }));
  expect(getWppCustomShows().length).toBe(0);
  expect(getWppSlideMasterConfig().aspectRatio).toBe("16:9");

  restoreWppTabUiState("normal", 100, undefined);
  await importPptxBytesToWppSlides(bytes43);
  const newTabMasterJson = JSON.stringify(getWppSlideMasterConfig());
  restoreWppTabUiState("normal", 100, newTabMasterJson);
  expect(getWppSlideMasterConfig().aspectRatio).toBe("4:3");

  restoreWppTabUiState("normal", 100, tabAMasterJson);
  expect(getWppCustomShows().length).toBe(1);
  const epochBefore = getPdfTabSessionEpoch();
  restorePdfTabSnapshot({ activePageIdx: 0, rotationDeg: 0, ebookFontMode: "kai" });
  expect(getPdfTabSessionEpoch()).toBeGreaterThan(epochBefore);
  expect([getPdfEbookFontMode(), capturePdfTabSnapshot().ebookFontMode]).toEqual(["kai", "kai"]);
  expect(normalizeHydratedTabRecord({ tabId: "t2", rawPdfBytes: [37, 80, 68, 70] as unknown as Uint8Array }).rawPdfBytes).toBeInstanceOf(Uint8Array);
}

describe("Round 22 Office-R4: WPP Theme/Master, PDF Rotation/XRef/Strokes, Shortcuts & Collab Isolation", () => {
  it("Office-R4-01: unifies rotated PDF upright canvas pointer/API coords and orthogonal user-space matrix", verifyPdfRotationMouseApiAndMatrix);
  it("Office-R4-01b: supports styled text strokes, graffiti vector compact export, and entity-safe search highlight", verifyPdfRichTextCompactGraffitiAndEntitySearch);
  it("Office-R4-02: decodes Flate+Predictor 12 /XRef & /ObjStm with indirect /Length, /Pages tree order & slim Undo", verifyPdf15FlatePredictorTreeAndUndoBypass);
  it("Office-R4-03 & R4-04: preserves 4:3 & 12700 EMU sldSz roundtrip, master bg linkage, non-adjacent grpSp & srcRect", verifyPptxSldSz43AndWidescreenMasterAndNonAdjacentGroup);
  it("Office-R4-05 & R4-06: guards single-layer Group, clusters multi-group, and batch-applies typography & paragraph props", verifyWppGroupGuardAndMultiSelectBatchProps);
  it("Office-R4-07: reconciles remote Writer/PDF/WPP deltas into Undo history without erasing peer edits", verifyCollabUndoDeltaPreservesRemoteEdits);
  it("Office-R4-07b: isolates customShows, PDF session epochs, and 4:3 PPTX master across tab switches", verifyTabMasterCustomShowsAnd43ImportIsolation);
});
