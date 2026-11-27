import { describe, expect, it, vi } from "vitest";
import {
  assembleBinaryPdf14Document,
  encodeZlibStoredBytes,
  type BinaryPdfObjectSpec
} from "../PdfAcroFormAndImageXObjectCodec";
import {
  cloneExtractedPdfStrokeRecord,
  computePdfPageContentSignature,
  exportIncrementalAnnotatedPdfBytes,
  serializePagesSubsetToPdf14Bytes,
  type PdfPageModel
} from "../PdfAdvancedToolsEngine";
import type { PdfRichStrokeRecord } from "../PdfContextMeasureAndOverlays";
import {
  PdfStreamInflationLimitError,
  inflateZlibBytesSync,
  scanTopLevelPdfPrimitives
} from "../PdfIncrementalXrefAndMatrixCodec";
import {
  appendMergedPdfPages,
  applyCommandToPdfZoom,
  exportAnnotatedPdfBytes,
  extractPdfPageSubsetToBytes,
  loadExtractedPdfPagesIntoStore
} from "../PdfReaderCanvas";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import { extractRealPdfPagesFromBinary } from "../WoContentRecognizeAndPdfStream";
import { disposeWppCountdownWidget } from "../WppDeepCommandsEngine";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  disposeWppPresentationListeners,
  exportWppSlidesToVectorPdfBytes,
  renderWppPresentationCanvas,
  selectWppStageLayers,
  setFocusedWppTableCell,
  syncWppTypographyToRibbon,
  type WppSlideData,
  type WppStageLayer
} from "../WppPresentationCanvas";
import { decodeZipArchive, encodeZipStoreArchive } from "../ZipArchiveCodec";

interface NodeZlibBindings {
  deflateRawSync: (input: Uint8Array) => Uint8Array;
  deflateSync: (input: Uint8Array, opts?: { level?: number }) => Uint8Array;
}

function getNodeZlibForTest(): NodeZlibBindings {
  const procObj = (globalThis as Record<string, unknown>).process as
    | { getBuiltinModule?: (moduleName: string) => unknown }
    | undefined;
  if (typeof procObj?.getBuiltinModule === "function") {
    return procObj.getBuiltinModule("node:zlib") as NodeZlibBindings;
  }
  throw new Error("Node builtin module loader unavailable in test runtime");
}

function computeCrc32ForZipTest(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i]!;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeZipHeadersIntoBuffer(
  total: Uint8Array,
  nameBytes: Uint8Array,
  compPayload: Uint8Array,
  rawLen: number,
  crc: number,
  method: 0 | 8,
  gpFlag: number,
  comment: Uint8Array
): void {
  const view = new DataView(total.buffer);
  const localLen = 30 + nameBytes.length + compPayload.length;
  const centralLen = 46 + nameBytes.length;
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, gpFlag, true);
  view.setUint16(8, method, true);
  view.setUint32(14, crc, true);
  view.setUint32(18, compPayload.length, true);
  view.setUint32(22, rawLen, true);
  view.setUint16(26, nameBytes.length, true);
  total.set(nameBytes, 30);
  total.set(compPayload, 30 + nameBytes.length);
  view.setUint32(localLen, 0x02014b50, true);
  view.setUint16(localLen + 4, 20, true);
  view.setUint16(localLen + 6, 20, true);
  view.setUint16(localLen + 8, gpFlag, true);
  view.setUint16(localLen + 10, method, true);
  view.setUint32(localLen + 16, crc, true);
  view.setUint32(localLen + 20, compPayload.length, true);
  view.setUint32(localLen + 24, rawLen, true);
  view.setUint16(localLen + 28, nameBytes.length, true);
  total.set(nameBytes, localLen + 46);
  const eocdPos = localLen + centralLen;
  view.setUint32(eocdPos, 0x06054b50, true);
  view.setUint16(eocdPos + 8, 1, true);
  view.setUint16(eocdPos + 10, 1, true);
  view.setUint32(eocdPos + 12, centralLen, true);
  view.setUint32(eocdPos + 16, localLen, true);
  view.setUint16(eocdPos + 20, comment.length, true);
  total.set(comment, eocdPos + 22);
}

function buildCustomZipArchive(opts: {
  nameBytes: Uint8Array;
  rawPayload: Uint8Array;
  method: 0 | 8;
  gpFlag: number;
  commentBytes?: Uint8Array;
}): Uint8Array {
  const zlibMod = getNodeZlibForTest();
  const compPayload = opts.method === 8 ? new Uint8Array(zlibMod.deflateRawSync(opts.rawPayload)) : opts.rawPayload;
  const crc = computeCrc32ForZipTest(opts.rawPayload);
  const comment = opts.commentBytes ?? new Uint8Array(0);
  const total = new Uint8Array(30 + opts.nameBytes.length + compPayload.length + 46 + opts.nameBytes.length + 22 + comment.length);
  writeZipHeadersIntoBuffer(total, opts.nameBytes, compPayload, opts.rawPayload.length, crc, opts.method, opts.gpFlag, comment);
  return total;
}

function makeTinyJpegDataUrl(markerByte: number): { bytes: Uint8Array; dataUrl: string } {
  const bytes = new Uint8Array([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x02, 0x03,
    0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    markerByte, 0xaa, 0x55,
    0xff, 0xd9
  ]);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]!);
  return { bytes, dataUrl: `data:image/jpeg;base64,${btoa(bin)}` };
}

function makePngChunk(chunkType: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = chunkType.charCodeAt(i);
  out.set(data, 8);
  const crc = computeCrc32ForZipTest(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

function makeRgba2x2TranslucentPngDataUrl(): string {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, 2, false);
  ihdrView.setUint32(4, 2, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rawScanlines = new Uint8Array([
    0, 255, 0, 0, 128, 0, 255, 0, 255,
    0, 0, 0, 255, 64, 255, 255, 0, 0
  ]);
  const idatBytes = encodeZlibStoredBytes(rawScanlines);
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const c1 = makePngChunk("IHDR", ihdr);
  const c2 = makePngChunk("IDAT", idatBytes);
  const c3 = makePngChunk("IEND", new Uint8Array(0));
  const total = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  total.set(sig, 0);
  total.set(c1, sig.length);
  total.set(c2, sig.length + c1.length);
  total.set(c3, sig.length + c1.length + c2.length);
  let bin = "";
  for (let i = 0; i < total.length; i += 1) bin += String.fromCharCode(total[i]!);
  return `data:image/png;base64,${btoa(bin)}`;
}

function toPdfModelFromExtracted(extracted: Awaited<ReturnType<typeof extractRealPdfPagesFromBinary>>): PdfPageModel[] {
  return extracted.map((item, idx) => {
    const model: PdfPageModel = {
      sourcePageIndex: item.sourcePageIndex ?? idx,
      sourceDocId: item.sourceDocId,
      pageTitle: item.title,
      plainParagraphs: [...item.paragraphs],
      tableRows: item.tableRows.map((row) => [...row]),
      strokes: (item.strokes ?? []).map((st) => cloneExtractedPdfStrokeRecord(st)),
      bodyHtml: ""
    };
    if (item.externalSourcePdfBytes) model.externalSourcePdfBytes = item.externalSourcePdfBytes;
    model.initialContentSignature = computePdfPageContentSignature(model);
    return model;
  });
}

async function verifyZipFallbackAndEncryptedReject(): Promise<void> {
  const enc = new TextEncoder();
  const payloadWithFakeEocd = new Uint8Array([0x41, 0x50, 0x4b, 0x05, 0x06, 0x00, 0x00, 0x42]);
  const deflateZip = buildCustomZipArchive({
    nameBytes: enc.encode("doc/hello.txt"),
    rawPayload: payloadWithFakeEocd,
    method: 8,
    gpFlag: 0x0800,
    commentBytes: enc.encode("Archive Tail Comment")
  });
  const savedStream = (globalThis as Record<string, unknown>).DecompressionStream;
  try {
    delete (globalThis as Record<string, unknown>).DecompressionStream;
    const mapNoWeb = await decodeZipArchive(deflateZip);
    expect(mapNoWeb.get("doc/hello.txt")).toEqual(payloadWithFakeEocd);
  } finally {
    if (savedStream !== undefined) (globalThis as Record<string, unknown>).DecompressionStream = savedStream;
  }
  const encryptedZip = buildCustomZipArchive({
    nameBytes: enc.encode("secret.xml"),
    rawPayload: enc.encode("top-secret"),
    method: 0,
    gpFlag: 0x0001
  });
  await expect(decodeZipArchive(encryptedZip)).rejects.toThrow(/加密|encrypted/i);
}

async function verifyZipGbkAndStoreDedupe(): Promise<void> {
  const enc = new TextEncoder();
  const gbkNameBytes = new Uint8Array([
    0x2f, 0x70, 0x70, 0x74, 0x5c, 0x6d, 0x65, 0x64, 0x69, 0x61, 0x5c,
    0xd6, 0xd0, 0xce, 0xc4, 0x2e, 0x70, 0x6e, 0x67
  ]);
  const gbkZip = buildCustomZipArchive({ nameBytes: gbkNameBytes, rawPayload: new Uint8Array([1, 2, 3, 4]), method: 0, gpFlag: 0x0000 });
  const gbkMap = await decodeZipArchive(gbkZip);
  expect(gbkMap.has("ppt/media/中文.png")).toBe(true);

  const stored = encodeZipStoreArchive([
    { fileName: "/ppt\\slides\\slide1.xml", content: enc.encode("OLD") },
    { fileName: "ppt/slides/slide1.xml", content: enc.encode("NEW") }
  ]);
  const storedView = new DataView(stored.buffer, stored.byteOffset, stored.byteLength);
  expect(storedView.getUint16(10, true)).not.toBe(0);
  expect(storedView.getUint16(12, true)).not.toBe(0);
  const decodedStored = await decodeZipArchive(stored);
  expect(new TextDecoder().decode(decodedStored.get("ppt/slides/slide1.xml"))).toBe("NEW");
}

async function verifyPptxMonotonicUniqueShapeIds(): Promise<void> {
  const manyLayers: WppStageLayer[] = Array.from({ length: 505 }, (_unused, idx) => ({
    layerId: `ly-mass-${idx}`,
    layerKind: "shape" as const,
    groupId: idx < 3 ? "grp-alpha" : undefined,
    leftPx: 20 + (idx % 10) * 15,
    topPx: 20 + (idx % 8) * 15,
    widthPx: 80,
    heightPx: 40,
    textContent: `N${idx}`
  }));
  const slide: WppSlideData = {
    slideId: "slide-mass",
    headline: "505 Layers Deck",
    subtitle: "Sub",
    bullets: ["Item"],
    speakerNotes: "",
    inkDataUrl: makeRgba2x2TranslucentPngDataUrl(),
    stageLayers: manyLayers
  };
  const pptxBytes = exportWppSlidesToPptxBytes([slide]);
  const zipMap = await decodeZipArchive(pptxBytes);
  const slideXml = new TextDecoder().decode(zipMap.get("ppt/slides/slide1.xml"));
  const allIds = Array.from(slideXml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g), (hit) => Number(hit[1]));
  expect(allIds.length).toBeGreaterThanOrEqual(508);
  expect(new Set(allIds).size).toBe(allIds.length);
}

function buildThreePageNativePdfWithJpeg(jpegBytes: Uint8Array, imgResName: string, labelPrefix: string): Uint8Array {
  const enc = new TextEncoder();
  const s1 = `BT /F1 14 Tf 72 720 Td (${labelPrefix}-PageOne) Tj ET\nq 100 0 0 80 72 560 cm /${imgResName} Do Q`;
  const s2 = `BT /F1 14 Tf 72 720 Td (${labelPrefix}-PageTwo) Tj ET\nq 100 0 0 80 72 560 cm /${imgResName} Do Q`;
  const s3 = `BT /F1 14 Tf 72 720 Td (${labelPrefix}-PageThree) Tj ET`;
  const specs: BinaryPdfObjectSpec[] = [
    { objId: 1, dictInnerText: "/Type /Catalog /Pages 2 0 R" },
    { objId: 2, dictInnerText: "/Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3" },
    { objId: 3, dictInnerText: "/Type /Font /Subtype /Type1 /BaseFont /Helvetica" },
    { objId: 4, dictInnerText: `/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 5 0 R /Resources << /Font << /F1 3 0 R >> /XObject << /${imgResName} 10 0 R >> >>` },
    { objId: 5, dictInnerText: "", streamBytes: enc.encode(s1) },
    { objId: 6, dictInnerText: `/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 7 0 R /Resources << /Font << /F1 3 0 R >> /XObject << /${imgResName} 10 0 R >> >>` },
    { objId: 7, dictInnerText: "", streamBytes: enc.encode(s2) },
    { objId: 8, dictInnerText: "/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 9 0 R /Resources << /Font << /F1 3 0 R >> >>" },
    { objId: 9, dictInnerText: "", streamBytes: enc.encode(s3) },
    { objId: 10, dictInnerText: "/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode", streamBytes: jpegBytes }
  ];
  return assembleBinaryPdf14Document(specs, 1);
}

async function verifyPdfBombGuardAndFakeStreamObjIsolation(): Promise<void> {
  const zlibMod = getNodeZlibForTest();
  const hugeRaw = new Uint8Array(17 * 1024 * 1024);
  const bombZlib = new Uint8Array(zlibMod.deflateSync(hugeRaw));
  expect(() => inflateZlibBytesSync(bombZlib)).toThrow(PdfStreamInflationLimitError);

  const enc = new TextEncoder();
  const poisonStream = enc.encode("q\n99 0 obj\n<< /Type /Page /Poisoned true >>\nendobj\nQ");
  const cleanPdf = assembleBinaryPdf14Document([
    { objId: 1, dictInnerText: "/Type /Catalog /Pages 2 0 R" },
    { objId: 2, dictInnerText: "/Type /Pages /Kids [3 0 R] /Count 1" },
    { objId: 3, dictInnerText: "/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R" },
    { objId: 4, dictInnerText: "", streamBytes: poisonStream }
  ], 1);
  const scanned = scanTopLevelPdfPrimitives(new TextDecoder("latin1").decode(cleanPdf));
  expect(scanned.latestObjById.has(99)).toBe(false);
  expect(scanned.rawDictById.has(99)).toBe(false);
  expect(scanned.latestObjById.has(3)).toBe(true);
}

async function verifySameSourceIncrementalPageTreeReorder(): Promise<{
  srcPdf: Uint8Array;
  imported: Awaited<ReturnType<typeof extractRealPdfPagesFromBinary>>;
}> {
  const origJpeg = makeTinyJpegDataUrl(0x31);
  const srcPdf = buildThreePageNativePdfWithJpeg(origJpeg.bytes, "ImOrig", "MainDoc");
  const imported = await extractRealPdfPagesFromBinary(srcPdf, "main.pdf");
  loadExtractedPdfPagesIntoStore(imported, srcPdf);
  applyCommandToPdfZoom(100, "reversepage");
  const reorderedInc = exportAnnotatedPdfBytes(srcPdf);
  expect(reorderedInc.subarray(0, srcPdf.byteLength)).toEqual(srcPdf);

  applyCommandToPdfZoom(100, "pagecopy");
  applyCommandToPdfZoom(100, "pagepaste");
  applyCommandToPdfZoom(100, "start_nextpage");
  applyCommandToPdfZoom(100, "pagedelete");

  const savedIncremental = exportAnnotatedPdfBytes(srcPdf);
  const savedLatin = new TextDecoder("latin1").decode(savedIncremental);
  expect(savedLatin).toContain("/Count 3");
  expect(savedLatin).toContain("/ImOrig");
  expect(savedLatin).not.toContain("MainDoc-PageTwo");
  const reimported = await extractRealPdfPagesFromBinary(savedIncremental, "reordered.pdf");
  expect(reimported.map((pg) => (pg.rawParagraphs ?? pg.paragraphs).join(" "))).toEqual(["MainDoc-PageThree", "MainDoc-PageThree", "MainDoc-PageOne"]);
  const strippedNativeLatin = savedLatin.replace(/%WO_MODEL_JSON:/g, "%XX_STRIP_JSON:");
  const pureNativeBytes = Uint8Array.from(strippedNativeLatin, (ch) => ch.charCodeAt(0) & 0xff);
  const nativeOnlyPages = await extractRealPdfPagesFromBinary(pureNativeBytes, "acrobat.pdf");
  expect(nativeOnlyPages.map((pg) => pg.paragraphs.join(" "))).toEqual(["MainDoc-PageThree", "MainDoc-PageThree", "MainDoc-PageOne"]);
  return { srcPdf, imported };
}

async function verifyLosslessSameSourceReorderSubsetAndMerge(): Promise<void> {
  const { srcPdf, imported } = await verifySameSourceIncrementalPageTreeReorder();
  const extJpeg = makeTinyJpegDataUrl(0x7b);
  loadExtractedPdfPagesIntoStore(imported, srcPdf);
  const subsetBytes = extractPdfPageSubsetToBytes([2], srcPdf);
  const subsetLatin = new TextDecoder("latin1").decode(subsetBytes);
  expect(subsetLatin).toContain("/ImOrig");
  expect(subsetLatin).toContain("MainDoc-PageTwo");
  expect(subsetLatin).not.toContain("MainDoc-PageOne");

  const extPdf = buildThreePageNativePdfWithJpeg(extJpeg.bytes, "ImExt", "ExtDoc");
  const extPages = await extractRealPdfPagesFromBinary(extPdf, "ext.pdf");
  const extModels = toPdfModelFromExtracted(extPages);
  appendMergedPdfPages(extModels.slice(0, 1));
  const mergedOut = exportAnnotatedPdfBytes(srcPdf);
  const mergedLatin = new TextDecoder("latin1").decode(mergedOut);
  expect(mergedLatin).toContain("/ImOrig");
  expect(mergedLatin).toContain("/ImExt");
  expect(mergedLatin).toContain("ExtDoc-PageOne");
}

function buildSampleAcroFormSeedPdf(): Uint8Array {
  const enc = new TextEncoder();
  return assembleBinaryPdf14Document([
    { objId: 1, dictInnerText: "/Type /Catalog /Pages 2 0 R /AcroForm << /Fields [10 0 R] >>" },
    { objId: 2, dictInnerText: "/Type /Pages /Kids [4 0 R] /Count 1" },
    { objId: 3, dictInnerText: "/Type /Font /Subtype /Type1 /BaseFont /Helvetica" },
    { objId: 4, dictInnerText: "/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 5 0 R /Annots [11 0 R] /Resources << /Font << /F1 3 0 R >> >>" },
    { objId: 5, dictInnerText: "", streamBytes: enc.encode("BT /F1 14 Tf 72 760 Td (Application Form) Tj ET") },
    { objId: 10, dictInnerText: "/FT /Tx /T (user) /Kids [11 0 R]" },
    { objId: 11, dictInnerText: "/Type /Annot /Subtype /Widget /Parent 10 0 R /T (name) /V <FEFF5F204E09> /Rect [80 700 260 726]" }
  ], 1);
}

async function verifyPdfAcroFormBidirectionalRoundtrip(): Promise<void> {
  const rawPdf = buildSampleAcroFormSeedPdf();
  const imported = await extractRealPdfPagesFromBinary(rawPdf, "form.pdf");
  const pages = toPdfModelFromExtracted(imported);
  const richStrokes = pages[0]!.strokes as PdfRichStrokeRecord[];
  const widgets = richStrokes.filter((st) => st.subVariant === "form_field");
  expect(widgets).toHaveLength(1);
  expect(widgets[0]!.formFieldKey).toBe("user.name");
  expect(widgets[0]!.formFieldValue).toBe("张三");
  expect(widgets[0]!.origFieldObjId).toBe(11);

  widgets[0]!.formFieldValue = "李四";
  widgets[0]!.freeText = "user.name: 李四";
  const addedField: PdfRichStrokeRecord = {
    tool: "freetext", subVariant: "form_field", formFieldKey: "dept", formFieldValue: "研发部",
    freeText: "dept: 研发部", colorHex: "#0f172a", lineWidth: 1.5, fontSizePt: 12,
    points: [{ x: 100, y: 240 }, { x: 280, y: 274 }]
  };
  richStrokes.push(addedField);

  const updatedPdf = exportIncrementalAnnotatedPdfBytes(rawPdf, pages, 0);
  const updatedLatin = new TextDecoder("latin1").decode(updatedPdf);
  expect(updatedLatin).toContain("<FEFF674E56DB>");
  expect(updatedLatin).toContain("/Subtype /Form");
  expect(updatedLatin).toContain("/AP << /N");
  expect(updatedLatin).toContain("/NeedAppearances true");

  const reimported = await extractRealPdfPagesFromBinary(updatedPdf, "form-updated.pdf");
  const roundtripFields = new Map(
    (reimported[0]!.strokes ?? []).filter((st) => st.subVariant === "form_field").map((st) => [st.formFieldKey, st.formFieldValue])
  );
  expect(roundtripFields.get("user.name")).toBe("李四");
  expect(roundtripFields.get("dept")).toBe("研发部");
}

function compressWithCustomZlibHeader(rawText: string): Uint8Array {
  const zlibMod = getNodeZlibForTest();
  const compressed = zlibMod.deflateSync(new TextEncoder().encode(rawText), { level: 1 });
  return new Uint8Array(compressed);
}

function buildDualSubsetFontCMapPdf(): Uint8Array {
  const cmap1 = [
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
    "1 begincodespacerange <0000> <FFFF> endcodespacerange",
    "1 beginbfchar <0001> <7532> endbfchar",
    "1 beginbfrange <0002> <0003> [<4E59> <4E19>] endbfrange",
    "endcmap"
  ].join("\n");
  const cmap2 = [
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
    "1 begincodespacerange <0000> <FFFF> endcodespacerange",
    "1 beginbfchar <0001> <4E01> endbfchar",
    "1 beginbfrange <0002> <0003> <D840DC00> endbfrange",
    "endcmap"
  ].join("\n");
  const pageStream = [
    "BT 0.1 0 0 0.1 72 760 Tm /F1 120 Tf <000100020003> Tj",
    "0 -220 Td /F2 120 Tf <000100020003> Tj",
    "0 -220 Td /F3 120 Tf [(Hello\\(1\\)) -350 (World)] TJ ET"
  ].join("\n");
  const enc = new TextEncoder();
  return assembleBinaryPdf14Document([
    { objId: 1, dictInnerText: "/Type /Catalog /Pages 2 0 R" },
    { objId: 2, dictInnerText: "/Type /Pages /Kids [3 0 R] /Count 1" },
    { objId: 3, dictInnerText: "/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 7 0 R /F3 9 0 R >> >>" },
    { objId: 4, dictInnerText: "/Filter /FlateDecode", streamBytes: compressWithCustomZlibHeader(pageStream) },
    { objId: 5, dictInnerText: "/Type /Font /Subtype /Type0 /BaseFont /SubA /ToUnicode 6 0 R" },
    { objId: 6, dictInnerText: "", streamBytes: enc.encode(cmap1) },
    { objId: 7, dictInnerText: "/Type /Font /Subtype /Type0 /BaseFont /SubB /ToUnicode 8 0 R" },
    { objId: 8, dictInnerText: "", streamBytes: enc.encode(cmap2) },
    { objId: 9, dictInnerText: "/Type /Font /Subtype /Type1 /BaseFont /Helvetica" }
  ], 1);
}

async function verifyPerFontCMapSupplementaryPlaneAndTjLexer(): Promise<void> {
  const pages = await extractRealPdfPagesFromBinary(buildDualSubsetFontCMapPdf(), "multifont.pdf");
  expect(pages[0]!.paragraphs).toEqual([
    "甲乙丙",
    `丁${String.fromCodePoint(0x20000)}${String.fromCodePoint(0x20001)}`,
    "Hello(1) World"
  ]);
}

function verifyUnifiedWppTableMergeShiftAndTargetedSplit(): void {
  const slides = createInitialWppSlides();
  const tblLayer: WppStageLayer = {
    layerId: "tbl-u1",
    layerKind: "table",
    leftPx: 60,
    topPx: 180,
    widthPx: 400,
    heightPx: 160,
    rowHeightsPx: [40, 40, 40, 40],
    colWidthsPx: [100, 100, 100, 100],
    tableMatrix: [
      ["M1", "", "H3", "H4"],
      ["", "", "R1C2", "R1C3"],
      ["R2C0", "R2C1", "M2", ""],
      ["R3C0", "R3C1", "", ""]
    ],
    mergedCells: ["0,0:1,1", "2,2:3,3"]
  };
  slides[0]!.stageLayers = [tblLayer];
  selectWppStageLayers(["tbl-u1"]);

  setFocusedWppTableCell(0, 0);
  applyCommandToWppSlides(slides, 0, "InsertRowsBelow_AlwaysVisible");
  expect(tblLayer.mergedCells).toEqual(["0,0:2,1", "3,2:4,3"]);
  expect(tblLayer.rowHeightsPx).toHaveLength(5);

  setFocusedWppTableCell(1, 0);
  applyCommandToWppSlides(slides, 0, "DeleteRows");
  expect(tblLayer.mergedCells).toEqual(["0,0:1,1", "2,2:3,3"]);

  setFocusedWppTableCell(0, 0);
  applyCommandToWppSlides(slides, 0, "SplitCellsInTableToolTab");
  expect(tblLayer.mergedCells).toEqual(["2,2:3,3"]);

  setFocusedWppTableCell(0, 0);
  applyCommandToWppSlides(slides, 0, "MergeCells", "0,0:0,2");
  expect(tblLayer.mergedCells).toContain("0,0:0,2");
  expect(tblLayer.mergedCells).toContain("2,2:3,3");
}

async function verifyTitleIsolationAndRichBulletsRoundtrip(): Promise<void> {
  const slideXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">',
    '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>',
    '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="3200" b="1"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>Hero Title</a:t></a:r></a:p></p:txBody></p:sp>',
    '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content 2"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="l"/><a:r><a:rPr sz="1600"><a:solidFill><a:srgbClr val="334155"/></a:solidFill></a:rPr><a:t>Body Paragraph</a:t></a:r></a:p></p:txBody></p:sp>',
    '<p:sp><p:nvSpPr><p:cNvPr id="4" name="FreeBox"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="952500" y="1905000"/><a:ext cx="2857500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>',
    '<a:p><a:pPr algn="l" lvl="1"><a:buChar char="★"/></a:pPr><a:r><a:rPr sz="2200" b="1"><a:solidFill><a:srgbClr val="DC2626"/></a:solidFill></a:rPr><a:t>Key </a:t></a:r><a:r><a:rPr sz="1200" i="1"><a:solidFill><a:srgbClr val="2563EB"/></a:solidFill></a:rPr><a:t>Detail</a:t></a:r></a:p>',
    '<a:p><a:pPr algn="ctr"><a:buAutoNum type="arabicPeriod" startAt="3"/></a:pPr><a:r><a:rPr sz="1400"/><a:t>Numbered Line</a:t></a:r></a:p>',
    '<a:p><a:pPr algn="r"><a:buNone/></a:pPr><a:r><a:rPr sz="1400"/><a:t>No Bullet Tail</a:t></a:r></a:p>',
    '</p:txBody></p:sp>',
    '</p:spTree></p:cSld></p:sld>'
  ].join("");
  const enc = new TextEncoder();
  const minPptx = encodeZipStoreArchive([
    { fileName: "ppt/slides/slide1.xml", content: enc.encode(slideXml) }
  ]);

  const imported = await importPptxBytesToWppSlides(minPptx);
  const first = imported[0]!;
  expect(first.titleIsBold).toBe(true);
  expect(first.titleTextAlign).toBe("center");
  expect(first.titleTextColor).toBe("#ff0000");
  expect(first.isBold).toBeFalsy();
  expect(first.textAlign).toBe("left");
  expect(first.textColor).toBe("#334155");

  const reExported = exportWppSlidesToPptxBytes(imported);
  const roundtripped = await importPptxBytesToWppSlides(reExported);
  const richBox = roundtripped[0]!.stageLayers?.[0];
  expect(richBox?.richParagraphs).toHaveLength(3);
  expect(richBox?.richParagraphs?.[0]?.bulletMode).toBe("char");
  expect(richBox?.richParagraphs?.[0]?.bulletChar).toBe("★");
  expect(richBox?.richParagraphs?.[0]?.runs).toHaveLength(2);
  expect(richBox?.richParagraphs?.[0]?.runs[0]?.fontSizePt).toBe(22);
  expect(richBox?.richParagraphs?.[0]?.runs[0]?.textColor).toBe("#dc2626");
  expect(richBox?.richParagraphs?.[0]?.runs[1]?.fontSizePt).toBe(12);
  expect(richBox?.richParagraphs?.[0]?.runs[1]?.isItalic).toBe(true);
  expect(richBox?.richParagraphs?.[1]?.bulletMode).toBe("autoNum");
  expect(richBox?.richParagraphs?.[1]?.bulletStartAt).toBe(3);
  expect(richBox?.richParagraphs?.[2]?.bulletMode).toBe("none");
}

function buildSampleVectorImageSlide(jpegDataUrl: string, pngInk: string): WppSlideData {
  return {
    slideId: "s-vec-1",
    headline: "Vector & Image Export",
    subtitle: "Two Column",
    bullets: ["Left Col 1", "Left Col 2", "Right Col 1", "Right Col 2"],
    speakerNotes: "",
    layoutType: "twoColumn",
    inkDataUrl: pngInk,
    stageLayers: [
      { layerId: "pic-jpg", layerKind: "picture", leftPx: 60, topPx: 200, widthPx: 160, heightPx: 100, imageUrl: jpegDataUrl },
      { layerId: "pic-png", layerKind: "picture", leftPx: 240, topPx: 200, widthPx: 120, heightPx: 100, imageUrl: pngInk },
      { layerId: "shp-star", layerKind: "shape", shapePreset: "star5", leftPx: 400, topPx: 200, widthPx: 120, heightPx: 100, fillHex: "#fef08a", borderHex: "#ca8a04", textContent: "StarToken" },
      { layerId: "cxn-1", layerKind: "shape", isConnector: true, shapePreset: "bentConnector3", headEndType: "oval", tailEndType: "triangle", leftPx: 160, topPx: 340, widthPx: 200, heightPx: 40, borderHex: "#2563eb" }
    ]
  };
}

async function verifyTrueImageXObjectShapesConnectorsAndContracts(): Promise<void> {
  const jpegPic = makeTinyJpegDataUrl(0x52);
  const pngInk = makeRgba2x2TranslucentPngDataUrl();
  const slide = buildSampleVectorImageSlide(jpegPic.dataUrl, pngInk);

  const pptxBytes = exportWppSlidesToPptxBytes([slide]);
  const pptxMap = await decodeZipArchive(pptxBytes);
  const slideXml = new TextDecoder().decode(pptxMap.get("ppt/slides/slide1.xml"));
  expect(slideXml).toContain("<p:cxnSp>");
  expect(slideXml).toContain('prst="bentConnector3"');
  expect(slideXml).toContain('<a:tailEnd type="triangle"/>');
  const roundtripped = await importPptxBytesToWppSlides(pptxBytes);
  const rtCxn = roundtripped[0]!.stageLayers?.find((ly) => ly.layerId === "cxn-1");
  expect(rtCxn?.isConnector).toBe(true);
  expect(rtCxn?.tailEndType).toBe("triangle");

  const vecPdf = exportWppSlidesToVectorPdfBytes([slide], "16:9");
  const vecLatin = new TextDecoder("latin1").decode(vecPdf);
  expect(vecLatin).toContain("/Subtype /Image");
  expect(vecLatin).toContain("/Filter /DCTDecode");
  expect(vecLatin).toContain("/SMask");
  expect(vecLatin).not.toContain("[Picture]");
  expect(vecLatin).not.toContain("005B005000690063");

  const imgBoxStroke: PdfRichStrokeRecord = {
    tool: "freetext", subVariant: "image_box", imageDataUrl: pngInk,
    colorHex: "#2563eb", lineWidth: 1, points: [{ x: 80, y: 120 }, { x: 240, y: 240 }]
  };
  const pdfImgBoxModel: PdfPageModel = {
    pageTitle: "Img Annot", plainParagraphs: ["Body"], tableRows: [],
    strokes: [imgBoxStroke],
    bodyHtml: ""
  };
  expect(new TextDecoder("latin1").decode(serializePagesSubsetToPdf14Bytes([pdfImgBoxModel], 0))).toContain("/Subtype /Image");
}

class LiteDomNode {
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  textContent = "";
  innerHTML = "";
  contentEditable = "false";
  tabIndex = 0;
  draggable = false;
  readOnly = false;
  placeholder = "";
  dir = "";
  rowSpan = 1;
  colSpan = 1;
  style: Record<string, string> = { cssText: "" };
  dataset: Record<string, string> = {};
  parentNode: LiteDomNode | null = null;
  readonly children: LiteDomNode[] = [];
  private readonly attrs = new Map<string, string>();
  private readonly handlers = new Map<string, Array<(ev: unknown) => void>>();

  readonly classList = {
    add: (...cls: string[]): void => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      cls.forEach((item) => { if (item) set.add(item); });
      this.className = [...set].join(" ");
    },
    remove: (...cls: string[]): void => {
      const drop = new Set(cls);
      this.className = this.className.split(/\s+/).filter((item) => item && !drop.has(item)).join(" ");
    },
    toggle: (token: string, force?: boolean): boolean => {
      const has = this.className.split(/\s+/).includes(token);
      const next = force ?? !has;
      if (next) this.classList.add(token);
      else this.classList.remove(token);
      return next;
    },
    contains: (token: string): boolean => this.className.split(/\s+/).includes(token)
  };

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get isConnected(): boolean {
    let cur: LiteDomNode | null = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur.tagName === "HTML";
  }
  get parentElement(): LiteDomNode | null { return this.parentNode; }
  setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
    if (name === "id") this.id = val;
    if (name === "class") this.className = val;
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      this.dataset[camel] = val;
    }
  }
  getAttribute(name: string): string | null {
    if (name === "id" && this.id) return this.id;
    if (name === "class" && this.className) return this.className;
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      if (this.dataset[camel] !== undefined) return this.dataset[camel]!;
    }
    return this.attrs.get(name) ?? null;
  }
  appendChild(child: LiteDomNode): LiteDomNode {
    child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: LiteDomNode[]): void { nodes.forEach((nd) => this.appendChild(nd)); }
  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  replaceWith(next: LiteDomNode): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) { next.remove(); next.parentNode = this.parentNode; this.parentNode.children[idx] = next; }
    this.parentNode = null;
  }
  addEventListener(evName: string, fn: (ev: unknown) => void): void {
    const arr = this.handlers.get(evName) ?? [];
    arr.push(fn);
    this.handlers.set(evName, arr);
  }
  dispatchEvent(evObj: { type?: string }): boolean {
    for (const fn of this.handlers.get(evObj.type ?? "") ?? []) fn(evObj);
    return true;
  }
  click(): void { this.dispatchEvent({ type: "click" }); }
  focus(): void {}
  blur(): void {}
  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((ch) => ch.contains(target));
  }
  closest(): LiteDomNode | null { return null; }
  querySelectorAll(sel: string): LiteDomNode[] { return queryLiteSubtree(this, sel); }
  querySelector(sel: string): LiteDomNode | null { return this.querySelectorAll(sel)[0] ?? null; }
}

function matchesLiteSelector(node: LiteDomNode, rawSel: string): boolean {
  let rest = rawSel.trim();
  for (const attrHit of rest.matchAll(/\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g)) {
    const actual = node.getAttribute(attrHit[1]!.trim());
    if (actual === null || (attrHit[2] !== undefined && actual !== attrHit[2])) return false;
  }
  rest = rest.replace(/\[[^\]]+\]/g, "");
  const idHit = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idHit && node.id !== idHit[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const clsHit of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!node.classList.contains(clsHit[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rest || node.tagName.toLowerCase() === rest.toLowerCase();
}

function queryLiteSubtree(root: LiteDomNode, selector: string): LiteDomNode[] {
  const results: LiteDomNode[] = [];
  const visit = (cur: LiteDomNode): void => {
    for (const child of cur.children) {
      if (matchesLiteSelector(child, selector)) results.push(child);
      visit(child);
    }
  };
  visit(root);
  return results;
}

function withLiteDomEnvironment(fn: () => void): void {
  const gBag = globalThis as Record<string, unknown>;
  const savedDoc = gBag.document;
  const savedWin = gBag.window;
  const htmlRoot = new LiteDomNode("html");
  const headEl = htmlRoot.appendChild(new LiteDomNode("head"));
  const bodyEl = htmlRoot.appendChild(new LiteDomNode("body"));
  const liteDoc = {
    head: headEl,
    body: bodyEl,
    documentElement: htmlRoot,
    activeElement: bodyEl,
    createElement: (tag: string): LiteDomNode => new LiteDomNode(tag),
    createElementNS: (_ns: string, tag: string): LiteDomNode => new LiteDomNode(tag),
    getElementById: (idVal: string): LiteDomNode | null => queryLiteSubtree(htmlRoot, `#${idVal}`)[0] ?? null,
    querySelectorAll: (sel: string): LiteDomNode[] => queryLiteSubtree(htmlRoot, sel),
    querySelector: (sel: string): LiteDomNode | null => queryLiteSubtree(htmlRoot, sel)[0] ?? null,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined
  };
  const liteWin = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined
  };
  gBag.document = liteDoc;
  gBag.window = liteWin;
  try {
    fn();
  } finally {
    if (savedDoc === undefined) delete gBag.document; else gBag.document = savedDoc;
    if (savedWin === undefined) delete gBag.window; else gBag.window = savedWin;
  }
}

function verifyDomBordersRibbonSyncAndSearch(): void {
  const slides = createInitialWppSlides();
  applyCommandToWppSlides(slides, 0, "inserttable", "2x2");
  const createdTbl = slides[0]!.stageLayers?.find((ly) => ly.layerKind === "table");
  expect(createdTbl?.borderHex).toBe("#cbd5e1");
  if (createdTbl?.tableMatrix) createdTbl.tableMatrix[1]![1] = "DeepCellNeedle99";

  applyCommandToWppSlides(slides, 0, "insertshape", "star5");
  const starLayer = slides[0]!.stageLayers?.[slides[0]!.stageLayers.length - 1];
  if (starLayer) {
    starLayer.fontFamily = "Georgia";
    starLayer.fontSizePt = 26;
    starLayer.isBold = true;
  }

  const fontInput = Object.assign(document.createElement("input"), { type: "text" });
  fontInput.setAttribute("data-wo-combo", "font-family");
  const sizeInput = Object.assign(document.createElement("input"), { type: "text" });
  sizeInput.setAttribute("data-wo-combo", "font-size");
  document.body.append(fontInput, sizeInput);

  const host = renderWppPresentationCanvas(slides, 0, () => undefined);
  document.body.appendChild(host);
  expect(host.querySelector('[data-wpp-shape-svg="1"]')).not.toBeNull();
  if (starLayer) selectWppStageLayers([starLayer.layerId]);
  syncWppTypographyToRibbon(slides, 0);
  expect(fontInput.value).toBe("Georgia");
  expect(sizeInput.value).toBe("26");

  applyCommandToWppSlides(slides, 0, "find");
  const findInput = renderWppPresentationCanvas(slides, 0, () => undefined).querySelector<HTMLInputElement>("#wo-wpp-find-input");
  expect(findInput).not.toBeNull();
  if (findInput) {
    findInput.value = "DeepCellNeedle99";
    findInput.dispatchEvent({ type: "input" } as Event);
  }
  expect(renderWppPresentationCanvas(slides, 0, () => undefined).querySelector(".wpp-slide-thumb.is-search-hit")).not.toBeNull();
  host.remove();
  fontInput.remove();
  sizeInput.remove();
}

function verifyCountdownAutoCleanupAndDispose(): void {
  vi.useFakeTimers();
  try {
    const slides = createInitialWppSlides();
    applyCommandToWppSlides(slides, 0, "wpp_countdown");
    const widget = document.getElementById("wo-wpp-countdown-widget");
    expect(widget).not.toBeNull();
    widget?.querySelector<HTMLButtonElement>('[data-countdown-action="toggle"]')?.click();
    widget?.remove();
    vi.advanceTimersByTime(1500);
    disposeWppCountdownWidget();
    disposeWppPresentationListeners();
    expect(document.getElementById("wo-wpp-countdown-widget")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
}

describe("Round 23 Wave 3: Lossless PDF PageTree/Merge, AcroForm, Per-Font CMap, WPP Table/RichText/Shapes & Zip Hardening", () => {
  it("[R23-W3-06] hardens ZipArchiveCodec fallback/EOCD/encryption/GB18030/dedupe and guarantees unique PPTX cNvPr@id", async () => {
    await verifyZipFallbackAndEncryptedReject();
    await verifyZipGbkAndStoreDedupe();
    await verifyPptxMonotonicUniqueShapeIds();
  });

  it("[R23-W3-01 & P1-5] enforces 16MB Flate bomb guard, skips stream fake obj, and preserves native PDF streams across reorder/subset/merge", async () => {
    await verifyPdfBombGuardAndFakeStreamObjIsolation();
    await verifyLosslessSameSourceReorderSubsetAndMerge();
  });

  it("[R23-W3-02] roundtrips PDF /AcroForm /Fields & /Widget annotations with UTF-16BE /V and /AP Form XObject", async () => {
    await verifyPdfAcroFormBidirectionalRoundtrip();
  });

  it("[R23-W3-04] isolates per-font ToUnicode CMaps, supplementary plane bfrange, and escaped/kerned TJ matrices", async () => {
    await verifyPerFontCMapSupplementaryPlaneAndTjLexer();
  });

  it("[R23-W3-03] unifies WPP table row/col shift, overlap merge fusion, and targeted unmerge without wiping other merges", () => {
    verifyUnifiedWppTableMergeShiftAndTargetedSplit();
  });

  it("[R23-W3-05] isolates PPTX Title styling from Body and roundtrips multi-paragraph rich runs and bullets", async () => {
    await verifyTitleIsolationAndRichBulletsRoundtrip();
  });

  it("[R23-W3-07 & Contracts] embeds true JPEG/PNG Image XObjects in PDF, supports connectors/SVG presets, cleans countdown, and syncs layer Ribbon", async () => {
    await verifyTrueImageXObjectShapesConnectorsAndContracts();
    withLiteDomEnvironment(() => {
      verifyDomBordersRibbonSyncAndSearch();
      verifyCountdownAutoCleanupAndDispose();
    });
  });
});
