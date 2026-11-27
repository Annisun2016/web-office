import {
  PDF_CANVAS_HEIGHT_PX,
  PDF_CANVAS_WIDTH_PX,
  buildPdfCodePointToUnicodeCMap,
  computePdfPageContentSignature,
  encodePdfUtf16BeHex,
  serializePdfPageStrokesOps,
  type PdfPageModel,
  type PdfStreamResourceNames,
  type PdfStrokeRecord
} from "./PdfAdvancedToolsEngine";
import type { PdfRichPageModel, PdfRichStrokeRecord } from "./PdfContextMeasureAndOverlays";
import {
  appendIncrementalBinaryPdfUpdate,
  assembleBinaryPdf14Document,
  buildWidgetNormalAppearanceSpec,
  collectOrigPageImportedAnnotIds,
  encodeImageDataUrlToPdfXObject,
  encodePdfUtf16BeWithBomHex,
  mapCanvasPointsToPdfUserRect,
  stripPdfDictKeyEntry,
  type BinaryPdfObjectSpec
} from "./PdfAcroFormAndImageXObjectCodec";
import {
  buildVisualA4ToPageUserSpaceMatrixOp,
  collectCustomAlphaGsEntries,
  inspectPdfObjectGraph,
  readBalancedDictInner,
  resolveEffectiveOrigPageBox,
  resolveEffectiveOrigPageRotateDeg,
  resolveObjStreamSlice,
  resolvePdfVisualPageSizePt,
  type ActivePdfObjectGraph,
  type ExtendedPdfTailInfo,
  type PdfBoxTuple,
  type PdfVisualSizePt
} from "./PdfIncrementalXrefAndMatrixCodec";

const DOC_ID_BY_BYTES = new WeakMap<Uint8Array, string>();
const BYTES_BY_DOC_ID = new Map<string, Uint8Array>();
const DELETED_ANNOT_IDS_BY_STROKES = new WeakMap<readonly PdfStrokeRecord[], Set<number>>();
const MAX_CACHED_SOURCE_PDFS = 24;
let nextSourcePdfSeq = 1;
let lastLoadedPrimaryPdfBytes: Uint8Array | undefined;

export function recordDeletedPdfStrokeOrigId(
  strokesRef: readonly PdfStrokeRecord[],
  removedStroke: PdfStrokeRecord | undefined,
  pageModel?: PdfPageModel
): void {
  const origId = (removedStroke as PdfRichStrokeRecord | undefined)?.origFieldObjId;
  if (typeof origId !== "number" || !Number.isFinite(origId)) return;
  let tracked = DELETED_ANNOT_IDS_BY_STROKES.get(strokesRef);
  if (!tracked) {
    tracked = new Set<number>();
    DELETED_ANNOT_IDS_BY_STROKES.set(strokesRef, tracked);
  }
  tracked.add(origId);
  if (pageModel) {
    const list = pageModel.deletedOrigAnnotObjIds ?? (pageModel.deletedOrigAnnotObjIds = []);
    if (!list.includes(origId)) list.push(origId);
  }
}

export function registerPdfSourceBytes(pdfBytes: Uint8Array, isPrimary = false): string {
  if (isPrimary) lastLoadedPrimaryPdfBytes = pdfBytes;
  const existingId = DOC_ID_BY_BYTES.get(pdfBytes);
  if (existingId) {
    BYTES_BY_DOC_ID.set(existingId, pdfBytes);
    return existingId;
  }
  const createdId = `pdf_src_${nextSourcePdfSeq++}`;
  DOC_ID_BY_BYTES.set(pdfBytes, createdId);
  BYTES_BY_DOC_ID.set(createdId, pdfBytes);
  if (BYTES_BY_DOC_ID.size > MAX_CACHED_SOURCE_PDFS) {
    const oldestKey = BYTES_BY_DOC_ID.keys().next().value;
    if (oldestKey) BYTES_BY_DOC_ID.delete(oldestKey);
  }
  return createdId;
}

export function setActiveTabSourcePdfBytes(pdfBytes?: Uint8Array): void {
  lastLoadedPrimaryPdfBytes = pdfBytes;
  if (pdfBytes && pdfBytes.byteLength > 0) registerPdfSourceBytes(pdfBytes, true);
}

export function getActiveTabSourcePdfBytes(): Uint8Array | undefined {
  return lastLoadedPrimaryPdfBytes;
}

export function attachNonEnumerableExternalBytes(target: object, pdfBytes?: Uint8Array): void {
  if (!pdfBytes || pdfBytes.byteLength === 0) return;
  Object.defineProperty(target, "externalSourcePdfBytes", {
    value: pdfBytes,
    enumerable: false,
    writable: true,
    configurable: true
  });
}

export function resolvePageSourcePdfBytes(
  page: PdfPageModel,
  fallbackPrimaryBytes?: Uint8Array
): Uint8Array | undefined {
  if (page.externalSourcePdfBytes && page.externalSourcePdfBytes.byteLength > 0) {
    return page.externalSourcePdfBytes;
  }
  if (page.sourceDocId) {
    const cached = BYTES_BY_DOC_ID.get(page.sourceDocId);
    if (cached && cached.byteLength > 0) return cached;
  }
  if (page.sourcePageIndex !== undefined) {
    if (fallbackPrimaryBytes && fallbackPrimaryBytes.byteLength > 0) return fallbackPrimaryBytes;
    if (lastLoadedPrimaryPdfBytes && lastLoadedPrimaryPdfBytes.byteLength > 0) return lastLoadedPrimaryPdfBytes;
  }
  return undefined;
}

export function isPageBodyUnmutatedFromNativeSource(page: PdfPageModel, allowImplicitSameIndex = false): boolean {
  if (page.presetKind === "blank" || page.presetKind === "demo1" || page.presetKind === "demo2") return false;
  if (page.sourcePageIndex === undefined) return allowImplicitSameIndex;
  if (page.sourcePageIndex < 0) return false;
  if (page.initialContentSignature === undefined) return true;
  return computePdfPageContentSignature(page) === page.initialContentSignature;
}

const INCREMENTAL_RES: PdfStreamResourceNames = { f1: "/WoF1", f2: "/WoF2", gs1: "/WoGS1" };

function parseHexColorRgbTriplet(hexRaw: string | undefined, fallback: string): string {
  if (!hexRaw) return fallback;
  const clean = hexRaw.trim().replace(/^#/, "");
  if (!/^[0-9A-Fa-f]{6}/.test(clean)) return fallback;
  const rVal = (Number.parseInt(clean.slice(0, 2), 16) / 255).toFixed(2);
  const gVal = (Number.parseInt(clean.slice(2, 4), 16) / 255).toFixed(2);
  const bVal = (Number.parseInt(clean.slice(4, 6), 16) / 255).toFixed(2);
  return `${rVal} ${gVal} ${bVal}`;
}

export function allocImageXObjectIntoSpecs(
  imageDataUrl: string,
  allocObjId: () => number,
  outSpecs: BinaryPdfObjectSpec[],
  pageXObjRefs: string[]
): string | null {
  const encodedImg = encodeImageDataUrlToPdfXObject(imageDataUrl);
  if (!encodedImg) return null;
  let smaskRef = "";
  if (encodedImg.smaskDictInnerWithoutLength && encodedImg.smaskStreamBytes) {
    const smId = allocObjId();
    outSpecs.push({ objId: smId, dictInnerText: encodedImg.smaskDictInnerWithoutLength, streamBytes: encodedImg.smaskStreamBytes });
    smaskRef = ` /SMask ${smId} 0 R`;
  }
  const imId = allocObjId();
  const imName = `/WoIm${imId}`;
  outSpecs.push({ objId: imId, dictInnerText: `${encodedImg.mainDictInnerWithoutLength}${smaskRef}`, streamBytes: encodedImg.mainStreamBytes });
  pageXObjRefs.push(`${imName} ${imId} 0 R`);
  return imName;
}

export function buildPageDecorAndImageBoxOps(
  pageModel: PdfPageModel,
  pageIdx: number,
  totalPages: number,
  visSizePt: PdfVisualSizePt,
  resNames: PdfStreamResourceNames,
  glyphHexSink: Set<string>,
  registerAlphaGs: (alpha: number) => string,
  allocImageXObj: (imageDataUrl: string) => string | null,
  hideAnnotations: boolean
): string {
  const ops: string[] = [];
  const richPage = pageModel as PdfRichPageModel;
  const visW = visSizePt.widthPt;
  const visH = visSizePt.heightPt;
  if (richPage.headerText?.trim()) {
    const hdrHex = encodePdfUtf16BeHex(richPage.headerText.trim(), glyphHexSink);
    ops.push(`q 0.39 0.45 0.55 rg BT ${resNames.f2} 9 Tf 48 ${(visH - 24).toFixed(2)} Td ${hdrHex} Tj ET Q`);
  }
  if (richPage.pageNumberEnabled) {
    const numStr = `— ${pageIdx + 1} / ${totalPages} —`;
    const numHex = encodePdfUtf16BeHex(numStr, glyphHexSink);
    const numX = Number(Math.max(48, visW / 2 - 28).toFixed(2));
    ops.push(`q 0.39 0.45 0.55 rg BT ${resNames.f2} 9 Tf ${numX} 20 Td ${numHex} Tj ET Q`);
  }
  if (hideAnnotations) return ops.join("\n");
  for (const rawSt of pageModel.strokes as PdfRichStrokeRecord[]) {
    if (rawSt.subVariant !== "image_box" || !rawSt.imageDataUrl || rawSt.points.length === 0) continue;
    const imName = allocImageXObj(rawSt.imageDataUrl);
    if (!imName) continue;
    const denomW = rawSt.basisSideways ? PDF_CANVAS_HEIGHT_PX : PDF_CANVAS_WIDTH_PX;
    const denomH = rawSt.basisSideways ? PDF_CANVAS_WIDTH_PX : PDF_CANVAS_HEIGHT_PX;
    const inset = rawSt.clipInsetPx ?? 0;
    const pt0 = rawSt.points[0]!;
    const pt1 = rawSt.points.length > 1 ? rawSt.points[rawSt.points.length - 1]! : { x: pt0.x + 220, y: pt0.y + 120 };
    const xPt = Number((((Math.min(pt0.x, pt1.x) + inset) / denomW) * visW).toFixed(2));
    const wPt = Number(((Math.max(24, Math.abs(pt1.x - pt0.x) - inset * 2) / denomW) * visW).toFixed(2));
    const hPt = Number(((Math.max(24, Math.abs(pt1.y - pt0.y) - inset * 2) / denomH) * visH).toFixed(2));
    const yPt = Number((visH - ((Math.min(pt0.y, pt1.y) + inset) / denomH) * visH - hPt).toFixed(2));
    const gsOp = typeof rawSt.opacity === "number" && rawSt.opacity > 0 && rawSt.opacity < 0.999 ? `${registerAlphaGs(rawSt.opacity)} gs ` : "";
    ops.push(`q ${gsOp}${wPt} 0 0 ${hPt} ${xPt} ${yPt} cm ${imName} Do Q`);
  }
  return ops.join("\n");
}

export function buildBackgroundUnderlayPdfOp(pageModel: PdfPageModel, box: PdfBoxTuple): string {
  const bgHex = (pageModel as PdfRichPageModel).backgroundHex?.trim();
  if (!bgHex || bgHex === "transparent") return "";
  const rgb = parseHexColorRgbTriplet(bgHex, "");
  if (!rgb) return "";
  const [llx, lly, urx, ury] = box;
  return `q ${rgb} rg ${llx} ${lly} ${urx - llx} ${ury - lly} re f Q`;
}

function buildWatermarkVectorOp(watermarkText: string, glyphHexSink: Set<string>, resNames: PdfStreamResourceNames): string {
  const trimmed = watermarkText.trim();
  if (!trimmed) return "";
  const isAscii = /^[\x20-\x7E]+$/.test(trimmed);
  const safeAscii = trimmed.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const operand = isAscii ? `(${safeAscii})` : encodePdfUtf16BeHex(trimmed, glyphHexSink);
  const fontRef = isAscii ? resNames.f1 : resNames.f2;
  return `q ${resNames.gs1} gs 0.78 0.80 0.84 rg BT ${fontRef} 38 Tf 0.8192 0.5736 -0.5736 0.8192 148 356 Tm ${operand} Tj ET Q`;
}

export function filterRegularOverlayStrokes(strokes: readonly PdfStrokeRecord[]): PdfStrokeRecord[] {
  return strokes.filter((stItem) => {
    const rich = stItem as PdfRichStrokeRecord;
    return rich.subVariant !== "form_field" && rich.subVariant !== "image_box";
  });
}

function extractSubDictFromDictText(
  dictSource: string,
  keyName: string,
  objDictById: ReadonlyMap<number, string>
): { resolvedInner: string; remainingDict: string } | null {
  const inlineHit = new RegExp(`${keyName}\\b(?![A-Za-z0-9_])\\s*<<`).exec(dictSource);
  if (inlineHit) {
    const bal = readBalancedDictInner(dictSource, inlineHit.index + inlineHit[0].length - 2);
    if (bal) {
      return {
        resolvedInner: bal.inner.trim(),
        remainingDict: `${dictSource.slice(0, inlineHit.index)} ${dictSource.slice(bal.endOffset)}`
      };
    }
  }
  const refHit = new RegExp(`${keyName}\\b(?![A-Za-z0-9_])\\s+(\\d+)\\s+\\d+\\s+R\\b`).exec(dictSource);
  if (refHit) {
    const resolvedInner = objDictById.get(Number.parseInt(refHit[1], 10)) ?? "";
    return {
      resolvedInner,
      remainingDict: `${dictSource.slice(0, refHit.index)} ${dictSource.slice(refHit.index + refHit[0].length)}`
    };
  }
  return null;
}

function resolveInheritedResourcesDictText(pageDictInner: string, objDictById: ReadonlyMap<number, string>): string {
  const own = extractSubDictFromDictText(pageDictInner, "/Resources", objDictById);
  if (own && own.resolvedInner) return own.resolvedInner;
  const visited = new Set<number>();
  let cur = pageDictInner;
  for (let depth = 0; depth < 16; depth += 1) {
    const parentHit = cur.match(/\/Parent\s+(\d+)\s+\d+\s+R\b/);
    if (!parentHit) break;
    const pid = Number.parseInt(parentHit[1], 10);
    if (visited.has(pid)) break;
    visited.add(pid);
    const pDict = objDictById.get(pid);
    if (!pDict) break;
    const pRes = extractSubDictFromDictText(pDict, "/Resources", objDictById);
    if (pRes && pRes.resolvedInner) return pRes.resolvedInner;
    cur = pDict;
  }
  return "";
}

function buildMergedPageResourcesDictText(
  origDictInner: string,
  objDictById: ReadonlyMap<number, string>,
  f1ObjId: number,
  f2ObjId: number,
  gsObjId: number,
  extraGsRefs: readonly string[],
  extraXObjRefs: readonly string[]
): string {
  const baseRes = resolveInheritedResourcesDictText(origDictInner, objDictById);
  const fontExt = extractSubDictFromDictText(baseRes, "/Font", objDictById);
  const afterFont = fontExt ? fontExt.remainingDict : baseRes;
  const gsExt = extractSubDictFromDictText(afterFont, "/ExtGState", objDictById);
  const afterGs = gsExt ? gsExt.remainingDict : afterFont;
  const xobjExt = extraXObjRefs.length > 0 ? extractSubDictFromDictText(afterGs, "/XObject", objDictById) : null;
  const restEntries = (xobjExt ? xobjExt.remainingDict : afterGs).replace(/\s+/g, " ").trim();

  const cleanFonts = (fontExt?.resolvedInner ?? "").replace(/\/WoF[12]\s+\d+\s+\d+\s+R/g, "").replace(/\s+/g, " ").trim();
  const cleanGs = (gsExt?.resolvedInner ?? "").replace(/\/WoGS(?:1|a\d+)\s+\d+\s+\d+\s+R/g, "").replace(/\s+/g, " ").trim();
  const cleanXObj = (xobjExt?.resolvedInner ?? "").replace(/\/WoIm\d+\s+\d+\s+\d+\s+R/g, "").replace(/\s+/g, " ").trim();

  const fontPart = `/Font << ${[cleanFonts, `/WoF1 ${f1ObjId} 0 R /WoF2 ${f2ObjId} 0 R`].filter(Boolean).join(" ")} >>`;
  const gsPart = `/ExtGState << ${[cleanGs, `/WoGS1 ${gsObjId} 0 R`, ...extraGsRefs].filter(Boolean).join(" ")} >>`;
  const xobjPart = extraXObjRefs.length > 0 ? ` /XObject << ${[cleanXObj, ...extraXObjRefs].filter(Boolean).join(" ")} >>` : "";
  return `/Resources << ${restEntries ? `${restEntries} ` : ""}${fontPart} ${gsPart}${xobjPart} >>`;
}

function extractBaseContentsRefs(dictInner: string, scalarById?: ReadonlyMap<number, string>): string[] {
  const tagMatch = dictInner.match(/\/WoBaseContents\s*\[([^\]]*)\]/);
  if (tagMatch) return Array.from(tagMatch[1].matchAll(/\d+\s+\d+\s+R\b/g), (hit) => hit[0]);
  const arrMatch = dictInner.match(/\/Contents\s*\[([^\]]*)\]/);
  if (arrMatch) return Array.from(arrMatch[1].matchAll(/\d+\s+\d+\s+R\b/g), (hit) => hit[0]);
  const refMatch = dictInner.match(/\/Contents\s+(\d+)\s+(\d+)\s+R\b/);
  if (!refMatch) return [];
  const refId = Number.parseInt(refMatch[1], 10);
  const scalarArr = scalarById?.get(refId)?.match(/^\[([^\]]*)\]$/)?.[1];
  if (scalarArr) return Array.from(scalarArr.matchAll(/\d+\s+\d+\s+R\b/g), (hit) => hit[0]);
  return [`${refId} ${refMatch[2]} R`];
}

function readExistingPageAnnotRefs(pageDictInner: string, scalarById?: ReadonlyMap<number, string>): string[] {
  const arrHit = pageDictInner.match(/\/Annots\s*\[([^\]]*)\]/);
  if (arrHit) return Array.from(arrHit[1].matchAll(/\d+\s+\d+\s+R\b/g), (hit) => hit[0].replace(/\s+/g, " "));
  const refHit = pageDictInner.match(/\/Annots\s+(\d+)\s+\d+\s+R\b/);
  if (!refHit || !scalarById) return [];
  const arrBody = scalarById.get(Number.parseInt(refHit[1], 10)) ?? "";
  return Array.from(arrBody.matchAll(/\d+\s+\d+\s+R\b/g), (hit) => hit[0].replace(/\s+/g, " "));
}

export interface AcroFormPageDeltaResult {
  extraPageAnnotRefs: string[];
  newRootFieldRefs: string[];
  modifiedObjects: BinaryPdfObjectSpec[];
}

export function buildPageAcroFormDelta(
  pageModel: PdfPageModel,
  targetPageObjId: number,
  isClonedDuplicatePage: boolean,
  pageBox: PdfBoxTuple,
  objDictById: ReadonlyMap<number, string>,
  f1ObjId: number,
  f2ObjId: number,
  glyphHexSink: Set<string>,
  allocObjId: () => number,
  encoder: TextEncoder,
  alreadyUpdatedFieldIds: Set<number>,
  hideAnnotations: boolean
): AcroFormPageDeltaResult {
  const extraPageAnnotRefs: string[] = [];
  const newRootFieldRefs: string[] = [];
  const modifiedObjects: BinaryPdfObjectSpec[] = [];
  if (hideAnnotations) return { extraPageAnnotRefs, newRootFieldRefs, modifiedObjects };
  const formStrokes = (pageModel.strokes as PdfRichStrokeRecord[]).filter((st) => st.subVariant === "form_field");
  for (const fieldSt of formStrokes) {
    const fieldName = fieldSt.formFieldKey?.trim() || "Field_1";
    const fieldVal = fieldSt.formFieldValue ?? "";
    const valHex = encodePdfUtf16BeWithBomHex(fieldVal, glyphHexSink);
    const rect = fieldSt.origPdfRect ?? mapCanvasPointsToPdfUserRect(fieldSt.points, fieldSt.basisSideways, pageBox);
    const apObjId = allocObjId();
    modifiedObjects.push(buildWidgetNormalAppearanceSpec(apObjId, rect, fieldVal, f1ObjId, f2ObjId, glyphHexSink, encoder));
    const origId = !isClonedDuplicatePage ? fieldSt.origFieldObjId : undefined;
    if (origId !== undefined && objDictById.has(origId) && !alreadyUpdatedFieldIds.has(origId)) {
      alreadyUpdatedFieldIds.add(origId);
      const baseFieldDict = stripPdfDictKeyEntry(stripPdfDictKeyEntry(objDictById.get(origId)!, "/V"), "/AP");
      modifiedObjects.push({ objId: origId, dictInnerText: `${baseFieldDict} /V ${valHex} /AP << /N ${apObjId} 0 R >>` });
      const parentFieldId = fieldSt.origParentFieldObjId;
      if (parentFieldId !== undefined && objDictById.has(parentFieldId) && !alreadyUpdatedFieldIds.has(parentFieldId)) {
        alreadyUpdatedFieldIds.add(parentFieldId);
        modifiedObjects.push({ objId: parentFieldId, dictInnerText: `${stripPdfDictKeyEntry(objDictById.get(parentFieldId)!, "/V")} /V ${valHex}` });
      }
    } else {
      const widgetId = allocObjId();
      const keyHex = encodePdfUtf16BeWithBomHex(fieldName, glyphHexSink);
      const ftName = fieldSt.formFieldType || "Tx";
      modifiedObjects.push({
        objId: widgetId,
        dictInnerText: `/Type /Annot /Subtype /Widget /FT /${ftName} /P ${targetPageObjId} 0 R /Rect [${rect.join(" ")}] /F 4 /T ${keyHex} /V ${valHex} /DA (/WoF1 12 Tf 0 0 0 rg) /AP << /N ${apObjId} 0 R >>`
      });
      extraPageAnnotRefs.push(`${widgetId} 0 R`);
      newRootFieldRefs.push(`${widgetId} 0 R`);
    }
  }
  return { extraPageAnnotRefs, newRootFieldRefs, modifiedObjects };
}

function readExistingFieldRefsFromAcroDict(acroInner: string, scalarById: ReadonlyMap<number, string>): string[] {
  const arrHit = acroInner.match(/\/Fields\s*\[([^\]]*)\]/);
  if (arrHit) return Array.from(arrHit[1].matchAll(/\d+\s+\d+\s+R\b/g), (hit) => hit[0].replace(/\s+/g, " "));
  const refHit = acroInner.match(/\/Fields\s+(\d+)\s+\d+\s+R\b/);
  if (!refHit) return [];
  const body = scalarById.get(Number.parseInt(refHit[1], 10)) ?? "";
  return Array.from(body.matchAll(/\d+\s+\d+\s+R\b/g), (hit) => hit[0].replace(/\s+/g, " "));
}

function filterDeletedCatalogFieldRefs(
  existingFieldRefs: readonly string[],
  removedAnnotIds: ReadonlySet<number>,
  objDictById: ReadonlyMap<number, string>,
  scalarById: ReadonlyMap<number, string>,
  modifiedSpecs: BinaryPdfObjectSpec[]
): string[] {
  if (removedAnnotIds.size === 0) return [...existingFieldRefs];
  const keptRefs: string[] = [];
  for (const refStr of existingFieldRefs) {
    const fieldId = Number.parseInt(refStr, 10);
    if (removedAnnotIds.has(fieldId)) continue;
    const fieldDict = objDictById.get(fieldId);
    if (fieldDict && /\/Kids\b/.test(fieldDict)) {
      const kidRefs = readExistingFieldRefsFromAcroDict(fieldDict.replace(/\/Kids\b/, "/Fields"), scalarById);
      const keptKids = kidRefs.filter((kidRef) => !removedAnnotIds.has(Number.parseInt(kidRef, 10)));
      if (kidRefs.length > 0 && keptKids.length === 0) continue;
      if (keptKids.length < kidRefs.length) {
        const cleanParent = stripPdfDictKeyEntry(fieldDict, "/Kids");
        modifiedSpecs.push({ objId: fieldId, dictInnerText: `${cleanParent} /Kids [${keptKids.join(" ")}]`.trim() });
      }
    }
    keptRefs.push(refStr);
  }
  return keptRefs;
}

function buildUpdatedCatalogAcroFormSpec(
  tailInfo: ExtendedPdfTailInfo,
  scalarById: ReadonlyMap<number, string>,
  newRootFieldRefs: readonly string[],
  removedAnnotIds: ReadonlySet<number>,
  hasAnyFormMutation: boolean,
  f1ObjId: number,
  f2ObjId: number
): BinaryPdfObjectSpec[] {
  if (!hasAnyFormMutation && newRootFieldRefs.length === 0 && removedAnnotIds.size === 0) return [];
  const rootId = Number.parseInt(tailInfo.rootRef.match(/^(\d+)/)?.[1] ?? "", 10);
  const catalogDict = Number.isFinite(rootId) ? tailInfo.objDictById.get(rootId) : undefined;
  if (!catalogDict) return [];
  const extraParentSpecs: BinaryPdfObjectSpec[] = [];
  const acroRefHit = catalogDict.match(/\/AcroForm\s+(\d+)\s+\d+\s+R\b/);
  if (acroRefHit) {
    const acroId = Number.parseInt(acroRefHit[1], 10);
    const origAcro = tailInfo.objDictById.get(acroId) ?? "";
    const surviving = filterDeletedCatalogFieldRefs(readExistingFieldRefsFromAcroDict(origAcro, scalarById), removedAnnotIds, tailInfo.objDictById, scalarById, extraParentSpecs);
    const mergedRefs = Array.from(new Set([...surviving, ...newRootFieldRefs]));
    const cleanAcro = stripPdfDictKeyEntry(stripPdfDictKeyEntry(origAcro, "/Fields"), "/NeedAppearances");
    const drPart = /\/DR\b/.test(cleanAcro) ? "" : ` /DR << /Font << /Helv ${f1ObjId} 0 R /WoF1 ${f1ObjId} 0 R /WoF2 ${f2ObjId} 0 R >> >> /DA (/Helv 12 Tf 0 0 0 rg)`;
    return [...extraParentSpecs, { objId: acroId, dictInnerText: `${cleanAcro} /Fields [${mergedRefs.join(" ")}] /NeedAppearances true${drPart}`.trim() }];
  }
  const inlineHit = /\/AcroForm\s*<</.exec(catalogDict);
  const inlineInner = inlineHit ? (readBalancedDictInner(catalogDict, inlineHit.index + inlineHit[0].length - 2)?.inner ?? "") : "";
  const baseFields = inlineInner ? readExistingFieldRefsFromAcroDict(inlineInner, scalarById) : [];
  const surviving = filterDeletedCatalogFieldRefs(baseFields, removedAnnotIds, tailInfo.objDictById, scalarById, extraParentSpecs);
  const mergedRefs = Array.from(new Set([...surviving, ...newRootFieldRefs]));
  const strippedCatalog = stripPdfDictKeyEntry(catalogDict, "/AcroForm");
  const acroInner = `/Fields [${mergedRefs.join(" ")}] /NeedAppearances true /DR << /Font << /Helv ${f1ObjId} 0 R /WoF1 ${f1ObjId} 0 R /WoF2 ${f2ObjId} 0 R >> >> /DA (/Helv 12 Tf 0 0 0 rg)`;
  return [...extraParentSpecs, { objId: rootId, dictInnerText: `${strippedCatalog} /AcroForm << ${acroInner} >>`.trim() }];
}

function buildIncrementalPageDictWithExtras(
  origDictInner: string,
  rotationDeltaDeg: number,
  underlayStreamId: number | null,
  overlayStreamId: number | null,
  resIds: { f1: number; f2: number; gs: number },
  objDictById: ReadonlyMap<number, string>,
  scalarById: ReadonlyMap<number, string>,
  extraGsRefs: readonly string[],
  extraXObjRefs: readonly string[],
  extraAnnotRefs: readonly string[],
  overrideParentObjId?: number,
  isCleanRebuild = false,
  removedAnnotIds?: ReadonlySet<number>
): string {
  const baseRefs = extractBaseContentsRefs(origDictInner, scalarById);
  const allRefsList = [
    ...(underlayStreamId !== null ? [`${underlayStreamId} 0 R`] : []),
    ...baseRefs,
    ...(overlayStreamId !== null ? [`${overlayStreamId} 0 R`] : [])
  ];
  const contentsClause = allRefsList.length === 1 ? `/Contents ${allRefsList[0]}` : `/Contents [${allRefsList.join(" ")}]`;
  const origRot = resolveEffectiveOrigPageRotateDeg(origDictInner, objDictById);
  const combinedRot = (((origRot + rotationDeltaDeg) % 360) + 360) % 360;
  const mergedRes = buildMergedPageResourcesDictText(origDictInner, objDictById, resIds.f1, resIds.f2, resIds.gs, extraGsRefs, extraXObjRefs);
  const keptOrigAnnots = readExistingPageAnnotRefs(origDictInner, scalarById).filter((refStr) => !removedAnnotIds?.has(Number.parseInt(refStr, 10)));
  const allAnnots = Array.from(new Set([...keptOrigAnnots, ...extraAnnotRefs]));
  const hasAnnotDiff = extraAnnotRefs.length > 0 || Boolean(removedAnnotIds && removedAnnotIds.size > 0);

  let cleaned = origDictInner
    .replace(/\/WoBaseContents\s*\[[^\]]*\]/g, "")
    .replace(/\/Contents\s*(?:\[[^\]]*\]|\d+\s+\d+\s+R)/g, "")
    .replace(/\/Rotate\s+-?\d+/g, "")
    .replace(/\/WoIncrementalAnnotations\s+(?:true|false)/g, "");
  if (hasAnnotDiff) cleaned = cleaned.replace(/\/Annots\s*(?:\[[^\]]*\]|\d+\s+\d+\s+R)/g, "");
  if (overrideParentObjId !== undefined) {
    cleaned = cleaned.replace(/\/Parent\s+\d+\s+\d+\s+R/g, `/Parent ${overrideParentObjId} 0 R`);
    if (!/\/MediaBox\b/.test(cleaned)) {
      cleaned = `${cleaned} /MediaBox [${resolveEffectiveOrigPageBox(origDictInner, objDictById).join(" ")}]`;
    }
  }
  const strippedRes = extractSubDictFromDictText(cleaned, "/Resources", objDictById);
  if (strippedRes) cleaned = strippedRes.remainingDict;
  const incTag = isCleanRebuild ? "" : " /WoIncrementalAnnotations true";
  const baseTag = !isCleanRebuild && baseRefs.length > 0 ? ` /WoBaseContents [${baseRefs.join(" ")}]` : "";
  const annotsTag = hasAnnotDiff ? ` /Annots [${allAnnots.join(" ")}]` : "";
  return `${cleaned.replace(/\s+/g, " ").trim()} /Rotate ${combinedRot}${incTag} ${contentsClause}${baseTag}${annotsTag} ${mergedRes}`;
}

function canExportViaSameSourceIncremental(
  originalPdfBytes: Uint8Array,
  pages: readonly PdfPageModel[],
  tailInfo: ExtendedPdfTailInfo
): boolean {
  if (pages.length === 0 || tailInfo.pageObjects.length === 0) return false;
  const allowImplicit = pages.length === tailInfo.pageObjects.length;
  const keptOrigIndices = new Set<number>();
  for (let idx = 0; idx < pages.length; idx += 1) {
    const page = pages[idx]!;
    if (!isPageBodyUnmutatedFromNativeSource(page, allowImplicit)) return false;
    const srcBytes = page.sourcePageIndex !== undefined ? resolvePageSourcePdfBytes(page, originalPdfBytes) : originalPdfBytes;
    if (srcBytes && srcBytes !== originalPdfBytes) return false;
    const effSrcIdx = page.sourcePageIndex ?? (allowImplicit ? idx : undefined);
    if (effSrcIdx === undefined || effSrcIdx >= tailInfo.pageObjects.length) return false;
    keptOrigIndices.add(effSrcIdx);
  }
  for (let origIdx = 0; origIdx < tailInfo.pageObjects.length; origIdx += 1) {
    if (!keptOrigIndices.has(origIdx)) return false;
  }
  return true;
}

function resolveCatalogPagesRootId(tailInfo: ExtendedPdfTailInfo): number | undefined {
  const rootId = Number.parseInt(tailInfo.rootRef.match(/^(\d+)/)?.[1] ?? "", 10);
  const catDict = Number.isFinite(rootId) ? tailInfo.objDictById.get(rootId) : undefined;
  const hit = catDict?.match(/\/Pages\s+(\d+)\s+\d+\s+R\b/);
  return hit ? Number.parseInt(hit[1], 10) : undefined;
}

interface IncrementalOverlayBuildCtx {
  pagesLen: number;
  normDelta: number;
  watermarkOp: string;
  hideAnnotations: boolean;
  resIds: { f1: number; f2: number; gs: number };
  extraGsRefs: readonly string[];
  lookupGs: (alpha: number) => string;
  glyphHexSet: Set<string>;
  allocObjId: () => number;
  encoder: TextEncoder;
  pagesRootObjId?: number;
  isCleanRebuild?: boolean;
}

function resolveRemovedOrigAnnotIdsForPage(
  pageModel: PdfPageModel,
  isDuplicateClone: boolean,
  hideAnnotations: boolean,
  origDictInner: string,
  graph: ActivePdfObjectGraph
): Set<number> {
  const removed = new Set<number>(pageModel.deletedOrigAnnotObjIds ?? []);
  if (isDuplicateClone) return removed;
  const trackedSet = DELETED_ANNOT_IDS_BY_STROKES.get(pageModel.strokes);
  if (trackedSet) {
    for (const delId of trackedSet) removed.add(delId);
  }
  if (!hideAnnotations && pageModel.importedOrigAnnotObjIds && pageModel.importedOrigAnnotObjIds.length > 0) {
    const aliveOrigIds = new Set<number>();
    for (const st of pageModel.strokes as PdfRichStrokeRecord[]) {
      if (typeof st.origFieldObjId === "number") aliveOrigIds.add(st.origFieldObjId);
    }
    const baseImported = new Set<number>([
      ...pageModel.importedOrigAnnotObjIds,
      ...collectOrigPageImportedAnnotIds(origDictInner, graph)
    ]);
    for (const origId of baseImported) {
      if (!aliveOrigIds.has(origId)) removed.add(origId);
    }
  }
  return removed;
}

function composePageOverlayStreamBody(
  pageModel: PdfPageModel,
  pageIdx: number,
  visSizePt: { widthPt: number; heightPt: number },
  matrixOp: string,
  allocImg: (url: string) => string | null,
  ctx: IncrementalOverlayBuildCtx
): string {
  const regularStrokes = ctx.hideAnnotations ? [] : filterRegularOverlayStrokes(pageModel.strokes).filter(
    (st) => (st as PdfRichStrokeRecord).origFieldObjId === undefined
  );
  const highlights = regularStrokes.filter((st) => st.tool === "highlight");
  const foregrounds = regularStrokes.filter((st) => st.tool !== "highlight");
  const hlOps = highlights.length > 0 ? serializePdfPageStrokesOps(highlights, ctx.glyphHexSet, INCREMENTAL_RES, ctx.lookupGs, visSizePt) : "";
  const fgOps = foregrounds.length > 0 ? serializePdfPageStrokesOps(foregrounds, ctx.glyphHexSet, INCREMENTAL_RES, ctx.lookupGs, visSizePt) : "";
  const decorOps = buildPageDecorAndImageBoxOps(pageModel, pageIdx, ctx.pagesLen, visSizePt, INCREMENTAL_RES, ctx.glyphHexSet, ctx.lookupGs, allocImg, ctx.hideAnnotations);
  const innerOverlay = [ctx.watermarkOp, hlOps, fgOps, decorOps].filter(Boolean).join("\n");
  return innerOverlay ? `q\n${matrixOp ? `${matrixOp}\n` : ""}${innerOverlay}\nQ` : "";
}

function buildSinglePageIncrementalSpecs(
  pageModel: PdfPageModel,
  pageIdx: number,
  origEntry: { objId: number; dictInner: string },
  targetPageObjId: number,
  isDuplicateClone: boolean,
  graph: ActivePdfObjectGraph,
  updatedFieldIds: Set<number>,
  ctx: IncrementalOverlayBuildCtx
): { specs: BinaryPdfObjectSpec[]; newRootFields: string[]; removedAnnotIds: Set<number> } {
  const specs: BinaryPdfObjectSpec[] = [];
  const origRot = resolveEffectiveOrigPageRotateDeg(origEntry.dictInner, graph.objDictById);
  const pageDelta = pageModel.pageRotationDeg !== undefined && !ctx.isCleanRebuild
    ? (((pageModel.pageRotationDeg - origRot) % 360) + 360) % 360
    : ctx.normDelta;
  const combinedRot = (((origRot + pageDelta) % 360) + 360) % 360;
  const pageBox = resolveEffectiveOrigPageBox(origEntry.dictInner, graph.objDictById);
  const visSizePt = resolvePdfVisualPageSizePt(pageBox, combinedRot);
  const matrixOp = buildVisualA4ToPageUserSpaceMatrixOp(pageBox, combinedRot, visSizePt);
  const pageXObjRefs: string[] = [];
  const allocImg = (url: string): string | null => allocImageXObjectIntoSpecs(url, ctx.allocObjId, specs, pageXObjRefs);
  const overlayBody = composePageOverlayStreamBody(pageModel, pageIdx, visSizePt, matrixOp, allocImg, ctx);
  const bgOp = buildBackgroundUnderlayPdfOp(pageModel, pageBox);
  const underlayId = bgOp ? ctx.allocObjId() : null;
  if (underlayId !== null) specs.push({ objId: underlayId, dictInnerText: "", streamBytes: ctx.encoder.encode(bgOp) });
  const isCleanRebuild = Boolean(ctx.isCleanRebuild);
  const overlayId = !isCleanRebuild || overlayBody.length > 0 ? ctx.allocObjId() : null;
  if (overlayId !== null) specs.push({ objId: overlayId, dictInnerText: "", streamBytes: ctx.encoder.encode(overlayBody) });
  const removedAnnotIds = resolveRemovedOrigAnnotIdsForPage(pageModel, isDuplicateClone, ctx.hideAnnotations, origEntry.dictInner, graph);
  const acroRes = buildPageAcroFormDelta(
    pageModel, targetPageObjId, isDuplicateClone, pageBox, graph.objDictById,
    ctx.resIds.f1, ctx.resIds.f2, ctx.glyphHexSet, ctx.allocObjId, ctx.encoder, updatedFieldIds, ctx.hideAnnotations
  );
  specs.push(...acroRes.modifiedObjects);
  const updatedDict = buildIncrementalPageDictWithExtras(
    origEntry.dictInner, pageDelta, underlayId, overlayId, ctx.resIds,
    graph.objDictById, graph.scalarById, ctx.extraGsRefs, pageXObjRefs, acroRes.extraPageAnnotRefs, ctx.pagesRootObjId, isCleanRebuild, removedAnnotIds
  );
  specs.push({ objId: targetPageObjId, dictInnerText: updatedDict });
  return { specs, newRootFields: acroRes.newRootFieldRefs, removedAnnotIds };
}

function buildSharedOverlayFontAndGsSpecs(
  ids: { f1: number; f2: number; cid: number; cmap: number; gs: number },
  glyphHexSet: ReadonlySet<string>,
  encoder: TextEncoder
): BinaryPdfObjectSpec[] {
  return [
    { objId: ids.f1, dictInnerText: "/Type /Font /Subtype /Type1 /BaseFont /Helvetica" },
    { objId: ids.f2, dictInnerText: `/Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UTF16-H /DescendantFonts [${ids.cid} 0 R] /ToUnicode ${ids.cmap} 0 R` },
    { objId: ids.cid, dictInnerText: "/Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >>" },
    { objId: ids.cmap, dictInnerText: "", streamBytes: encoder.encode(buildPdfCodePointToUnicodeCMap(glyphHexSet)) },
    { objId: ids.gs, dictInnerText: "/Type /ExtGState /CA 0.4 /ca 0.4" }
  ];
}

function collectIncrementalPageTreeSpecs(
  pages: readonly PdfPageModel[],
  tailInfo: ExtendedPdfTailInfo,
  graph: ActivePdfObjectGraph,
  isPageOrderChanged: boolean,
  pagesRootObjId: number | undefined,
  ctx: IncrementalOverlayBuildCtx
): { pageSpecs: BinaryPdfObjectSpec[]; allNewRootFields: string[]; allRemovedAnnotIds: Set<number> } {
  const usedOrigIds = new Set<number>();
  const updatedFieldIds = new Set<number>();
  const allNewRootFields: string[] = [];
  const allRemovedAnnotIds = new Set<number>();
  const finalKidsRefs: string[] = [];
  const pageSpecs: BinaryPdfObjectSpec[] = [];
  pages.forEach((pageModel, pageIdx) => {
    const effSrcIdx = pageModel.sourcePageIndex ?? pageIdx;
    const origEntry = tailInfo.pageObjects[effSrcIdx]!;
    const isDup = usedOrigIds.has(origEntry.objId);
    usedOrigIds.add(origEntry.objId);
    const targetPageObjId = isDup ? ctx.allocObjId() : origEntry.objId;
    finalKidsRefs.push(`${targetPageObjId} 0 R`);
    const built = buildSinglePageIncrementalSpecs(pageModel, pageIdx, origEntry, targetPageObjId, isDup, graph, updatedFieldIds, ctx);
    pageSpecs.push(...built.specs);
    allNewRootFields.push(...built.newRootFields);
    for (const delId of built.removedAnnotIds) allRemovedAnnotIds.add(delId);
  });
  if (isPageOrderChanged && pagesRootObjId !== undefined) {
    const cleanRoot = (tailInfo.objDictById.get(pagesRootObjId) ?? "/Type /Pages")
      .replace(/\/Kids\s*(?:\[[^\]]*\]|\d+\s+\d+\s+R)/g, "").replace(/\/Count\s+\d+/g, "").replace(/\s+/g, " ").trim();
    pageSpecs.push({ objId: pagesRootObjId, dictInnerText: `${cleanRoot} /Kids [${finalKidsRefs.join(" ")}] /Count ${finalKidsRefs.length}` });
  }
  return { pageSpecs, allNewRootFields, allRemovedAnnotIds };
}

export function tryExportLosslessSameSourceIncrementalPdf(
  originalPdfBytes: Uint8Array,
  pages: readonly PdfPageModel[],
  rotationDeltaDeg: number,
  watermarkText: string,
  hideAnnotations: boolean,
  trailingModelComment: string
): Uint8Array | null {
  const graph = inspectPdfObjectGraph(originalPdfBytes);
  const tailInfo = graph.tailInfo;
  if (!tailInfo || !canExportViaSameSourceIncremental(originalPdfBytes, pages, tailInfo)) return null;
  const isPageOrderChanged =
    pages.length !== tailInfo.pageObjects.length ||
    pages.some((pgItem, idx) => (pgItem.sourcePageIndex ?? idx) !== idx);
  const pagesRootObjId = isPageOrderChanged ? resolveCatalogPagesRootId(tailInfo) : undefined;
  if (isPageOrderChanged && pagesRootObjId === undefined) return null;
  const encoder = new TextEncoder();
  let nextObjId = tailInfo.maxObjId;
  const allocObjId = (): number => nextObjId++;
  const [f1ObjId, f2ObjId, cidObjId, cmapObjId, gsObjId] = [allocObjId(), allocObjId(), allocObjId(), allocObjId(), allocObjId()];
  const alphaCatalog = collectCustomAlphaGsEntries(pages);
  const extraGsSpecs: BinaryPdfObjectSpec[] = [];
  const extraGsRefs = Array.from(alphaCatalog.values(), (gsEntry) => {
    const customGsId = allocObjId();
    extraGsSpecs.push({ objId: customGsId, dictInnerText: `/Type /ExtGState /CA ${gsEntry.alphaVal} /ca ${gsEntry.alphaVal}` });
    return `${gsEntry.gsName} ${customGsId} 0 R`;
  });
  const glyphHexSet = new Set<string>(["0020"]);
  const ctx: IncrementalOverlayBuildCtx = {
    pagesLen: pages.length, normDelta: (((rotationDeltaDeg % 360) + 360) % 360),
    watermarkOp: buildWatermarkVectorOp(watermarkText, glyphHexSet, INCREMENTAL_RES),
    hideAnnotations, resIds: { f1: f1ObjId, f2: f2ObjId, gs: gsObjId }, extraGsRefs,
    lookupGs: (alphaVal) => alphaCatalog.get(Math.max(1, Math.min(99, Math.round(alphaVal * 100))))?.gsName ?? "/WoGS1",
    glyphHexSet, allocObjId, encoder, pagesRootObjId
  };
  const { pageSpecs, allNewRootFields, allRemovedAnnotIds } = collectIncrementalPageTreeSpecs(pages, tailInfo, graph, isPageOrderChanged, pagesRootObjId, ctx);
  const hasForms = pages.some((pg) => (pg.strokes as PdfRichStrokeRecord[]).some((st) => st.subVariant === "form_field"));
  const catalogSpecs = buildUpdatedCatalogAcroFormSpec(tailInfo, graph.scalarById, allNewRootFields, allRemovedAnnotIds, hasForms, f1ObjId, f2ObjId);
  const baseSpecs = buildSharedOverlayFontAndGsSpecs({ f1: f1ObjId, f2: f2ObjId, cid: cidObjId, cmap: cmapObjId, gs: gsObjId }, glyphHexSet, encoder);
  return appendIncrementalBinaryPdfUpdate(originalPdfBytes, [...baseSpecs, ...extraGsSpecs, ...pageSpecs, ...catalogSpecs], nextObjId, tailInfo, trailingModelComment);
}

function skipPdfLiteralOrHexSpan(syntaxText: string, cursor: number): number {
  if (syntaxText[cursor] === "(") {
    let depth = 0;
    let end = cursor;
    while (end < syntaxText.length) {
      if (syntaxText[end] === "\\") { end += 2; continue; }
      if (syntaxText[end] === "(") depth += 1;
      else if (syntaxText[end] === ")") { depth -= 1; if (depth === 0) return end + 1; }
      end += 1;
    }
    return syntaxText.length;
  }
  const endHex = syntaxText.indexOf(">", cursor + 1);
  return endHex >= 0 ? endHex + 1 : syntaxText.length;
}

function remapIndirectRefsInPdfSyntax(syntaxText: string, mapOldId: (oldId: number) => number): string {
  const outParts: string[] = [];
  let cursor = 0;
  while (cursor < syntaxText.length) {
    const twoChars = syntaxText.slice(cursor, cursor + 2);
    if (twoChars === "<<" || twoChars === ">>") {
      outParts.push(twoChars);
      cursor += 2;
      continue;
    }
    const ch = syntaxText[cursor];
    if (ch === "(" || ch === "<") {
      const stop = skipPdfLiteralOrHexSpan(syntaxText, cursor);
      outParts.push(syntaxText.slice(cursor, stop));
      cursor = stop;
      continue;
    }
    let nextSpecial = cursor + 1;
    while (nextSpecial < syntaxText.length) {
      const pair = syntaxText.slice(nextSpecial, nextSpecial + 2);
      if (pair === "<<" || pair === ">>" || syntaxText[nextSpecial] === "(" || syntaxText[nextSpecial] === "<") break;
      nextSpecial += 1;
    }
    const plainChunk = syntaxText.slice(cursor, nextSpecial).replace(/(\d+)\s+(\d+)\s+R\b/g, (_full, idRaw: string) => {
      return `${mapOldId(Number.parseInt(idRaw, 10))} 0 R`;
    });
    outParts.push(plainChunk);
    cursor = nextSpecial;
  }
  return outParts.join("");
}

interface SourceCloneSession {
  srcBytes: Uint8Array;
  graph: ActivePdfObjectGraph;
  remappedIds: Map<number, number>;
  sourcePageIds: Set<number>;
}

function cloneDependencyObjectSubgraph(
  oldId: number,
  session: SourceCloneSession,
  allocObjId: () => number,
  outObjects: BinaryPdfObjectSpec[]
): number {
  const existing = session.remappedIds.get(oldId);
  if (existing !== undefined) return existing;
  const newId = allocObjId();
  session.remappedIds.set(oldId, newId);
  const mapRef = (refOldId: number): number => {
    if (session.sourcePageIds.has(refOldId)) return session.remappedIds.get(refOldId) ?? newId;
    if (/\/Type\s*\/Pages\b/.test(session.graph.objDictById.get(refOldId) ?? "")) return 2;
    return cloneDependencyObjectSubgraph(refOldId, session, allocObjId, outObjects);
  };
  const stmRec = session.graph.activeStreamObjById.get(oldId);
  if (stmRec) {
    const rawSlice = resolveObjStreamSlice(stmRec, session.srcBytes, session.graph.scalarById) ?? new Uint8Array(0);
    const cleanDict = stmRec.dictInner.replace(/\/Length\s+(?:\d+\s+\d+\s+R|\d+)\b/g, "").trim();
    outObjects.push({ objId: newId, dictInnerText: remapIndirectRefsInPdfSyntax(cleanDict, mapRef), streamBytes: rawSlice });
    return newId;
  }
  const dictInner = session.graph.objDictById.get(oldId);
  if (dictInner !== undefined) {
    outObjects.push({ objId: newId, dictInnerText: remapIndirectRefsInPdfSyntax(dictInner, mapRef) });
    return newId;
  }
  const scalarRaw = session.graph.scalarById.get(oldId);
  if (scalarRaw !== undefined) {
    outObjects.push({ objId: newId, fullObjectText: `${newId} 0 obj ${remapIndirectRefsInPdfSyntax(scalarRaw, mapRef)} endobj` });
    return newId;
  }
  outObjects.push({ objId: newId, fullObjectText: `${newId} 0 obj null endobj` });
  return newId;
}

function materializeSourcePageDictBeforeRemap(origDictInner: string, srcGraph: ActivePdfObjectGraph): string {
  const stripped = origDictInner
    .replace(/\/Annots\s*(?:\[[^\]]*\]|\d+\s+\d+\s+R)/g, "")
    .replace(/\/Parent\s+\d+\s+\d+\s+R/g, "");
  const hasOwnRes = /\/Resources\b/.test(stripped);
  const inheritedRes = hasOwnRes ? "" : resolveInheritedResourcesDictText(origDictInner, srcGraph.objDictById);
  const boxClause = /\/MediaBox\b/.test(stripped) ? "" : ` /MediaBox [${resolveEffectiveOrigPageBox(origDictInner, srcGraph.objDictById).join(" ")}]`;
  const resClause = inheritedRes ? ` /Resources << ${inheritedRes} >>` : "";
  return `${stripped}${boxClause}${resClause}`.trim();
}

function cloneSingleNativePageIntoMergedObjects(
  pageModel: PdfPageModel,
  pageIdx: number,
  clonedPageId: number,
  origPageEntry: { objId: number; dictInner: string },
  session: SourceCloneSession,
  effectiveRot: number,
  objects: BinaryPdfObjectSpec[],
  ctx: IncrementalOverlayBuildCtx
): { clonedPageId: number; rootFormRefs: string[] } {
  session.remappedIds.set(origPageEntry.objId, clonedPageId);
  const origRot = resolveEffectiveOrigPageRotateDeg(origPageEntry.dictInner, session.graph.objDictById);
  const rotDelta = (((effectiveRot - origRot) % 360) + 360) % 360;
  const srcMaterialized = materializeSourcePageDictBeforeRemap(origPageEntry.dictInner, session.graph);
  const remappedSrcDict = remapIndirectRefsInPdfSyntax(srcMaterialized, (oldRefId) =>
    cloneDependencyObjectSubgraph(oldRefId, session, ctx.allocObjId, objects)
  );
  const targetDictLookup = new Map<number, string>();
  for (const existingObj of objects) {
    if (existingObj.dictInnerText !== undefined) targetDictLookup.set(existingObj.objId, existingObj.dictInnerText);
  }
  const targetGraphView: ActivePdfObjectGraph = {
    ...session.graph,
    objDictById: targetDictLookup,
    scalarById: new Map()
  };
  const localCtx: IncrementalOverlayBuildCtx = { ...ctx, normDelta: rotDelta, pagesRootObjId: 2, isCleanRebuild: true };
  const preRemappedEntry = { objId: clonedPageId, dictInner: `/Parent 2 0 R ${remappedSrcDict}` };
  const built = buildSinglePageIncrementalSpecs(pageModel, pageIdx, preRemappedEntry, clonedPageId, true, targetGraphView, new Set(), localCtx);
  objects.push(...built.specs);
  return { clonedPageId, rootFormRefs: built.newRootFields };
}

function resolveOrCreateCloneSession(
  srcBytes: Uint8Array | undefined,
  sessionsByBytes: Map<Uint8Array, SourceCloneSession>
): SourceCloneSession | undefined {
  if (!srcBytes) return undefined;
  const cached = sessionsByBytes.get(srcBytes);
  if (cached) return cached;
  const graph = inspectPdfObjectGraph(srcBytes);
  if (!graph.tailInfo || graph.tailInfo.pageObjects.length === 0) return undefined;
  const created: SourceCloneSession = {
    srcBytes,
    graph,
    remappedIds: new Map(),
    sourcePageIds: new Set(graph.tailInfo.pageObjects.map((po) => po.objId))
  };
  sessionsByBytes.set(srcBytes, created);
  return created;
}

function appendMergedPdfCoreObjects(
  objects: BinaryPdfObjectSpec[],
  pageRefs: readonly string[],
  allRootFormRefs: readonly string[],
  glyphHexSet: ReadonlySet<string>,
  encoder: TextEncoder
): void {
  const acroPart = allRootFormRefs.length > 0
    ? ` /AcroForm << /Fields [${allRootFormRefs.join(" ")}] /NeedAppearances true /DR << /Font << /Helv 3 0 R /WoF1 3 0 R /WoF2 4 0 R >> >> /DA (/Helv 12 Tf 0 0 0 rg) >>`
    : "";
  objects.push(
    { objId: 1, dictInnerText: `/Type /Catalog /Pages 2 0 R${acroPart}` },
    { objId: 2, dictInnerText: `/Type /Pages /Kids [${pageRefs.join(" ")}] /Count ${pageRefs.length}` },
    ...buildSharedOverlayFontAndGsSpecs({ f1: 3, f2: 4, cid: 5, cmap: 6, gs: 7 }, glyphHexSet, encoder)
  );
}

function appendFallbackRenderedPageObjects(
  streamBodies: readonly string[],
  firstReservedPageObjId: number,
  normRot: number,
  extraGsRefs: readonly string[],
  allocObjId: () => number,
  encoder: TextEncoder,
  pageRefs: string[],
  objects: BinaryPdfObjectSpec[]
): void {
  const gsDictStr = ["/GS1 7 0 R", "/WoGS1 7 0 R", ...extraGsRefs].join(" ");
  streamBodies.forEach((streamBody, idx) => {
    const pageObjId = idx === 0 ? firstReservedPageObjId : allocObjId();
    const contentObjId = allocObjId();
    pageRefs.push(`${pageObjId} 0 R`);
    objects.push(
      { objId: pageObjId, dictInnerText: `/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Rotate ${normRot} /Contents ${contentObjId} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R /WoF1 3 0 R /WoF2 4 0 R >> /ExtGState << ${gsDictStr} >> >>` },
      { objId: contentObjId, dictInnerText: "", streamBytes: encoder.encode(streamBody) }
    );
  });
}

function createReservedPageIdAllocator(pageCount: number): { reservedPageIds: number[]; allocObjId: () => number } {
  const reservedPageIds = Array.from({ length: pageCount }, (_unused, idx) => 8 + idx * 2);
  const reservedSet = new Set<number>(reservedPageIds);
  let nextObjId = 9;
  const allocObjId = (): number => {
    while (reservedSet.has(nextObjId)) nextObjId += 1;
    return nextObjId++;
  };
  return { reservedPageIds, allocObjId };
}

function cloneOrRenderSingleMergedPage(
  pageModel: PdfPageModel,
  pageIdx: number,
  reservedPageId: number,
  fallbackOriginalBytes: Uint8Array | undefined,
  normRot: number,
  sessionsByBytes: Map<Uint8Array, SourceCloneSession>,
  renderFallbackPageStreams: (page: PdfPageModel, glyphHexSink: Set<string>, lookupGs: (alpha: number) => string) => string[],
  ctx: IncrementalOverlayBuildCtx,
  pageRefs: string[],
  allRootFormRefs: string[],
  objects: BinaryPdfObjectSpec[]
): void {
  const srcBytes = isPageBodyUnmutatedFromNativeSource(pageModel) ? resolvePageSourcePdfBytes(pageModel, fallbackOriginalBytes) : undefined;
  const session = resolveOrCreateCloneSession(srcBytes, sessionsByBytes);
  const origEntry = session && pageModel.sourcePageIndex !== undefined ? session.graph.tailInfo?.pageObjects[pageModel.sourcePageIndex] : undefined;
  if (session && origEntry) {
    const origPageRot = resolveEffectiveOrigPageRotateDeg(origEntry.dictInner, session.graph.objDictById);
    const effRot = pageModel.pageRotationDeg !== undefined ? (((pageModel.pageRotationDeg % 360) + 360) % 360) : origPageRot;
    const cloned = cloneSingleNativePageIntoMergedObjects(pageModel, pageIdx, reservedPageId, origEntry, session, effRot, objects, ctx);
    pageRefs.push(`${cloned.clonedPageId} 0 R`);
    allRootFormRefs.push(...cloned.rootFormRefs);
    return;
  }
  const fallbackRot = pageModel.pageRotationDeg !== undefined ? (((pageModel.pageRotationDeg % 360) + 360) % 360) : normRot;
  appendFallbackRenderedPageObjects(
    renderFallbackPageStreams(pageModel, ctx.glyphHexSet, ctx.lookupGs),
    reservedPageId, fallbackRot, ctx.extraGsRefs, ctx.allocObjId, ctx.encoder, pageRefs, objects
  );
}

export function tryCloneAndMergeNativePdfPages(
  pages: readonly PdfPageModel[],
  fallbackOriginalBytes: Uint8Array | undefined,
  targetRotationDeg: number,
  watermarkText: string,
  hideAnnotations: boolean,
  trailingModelComment: string,
  renderFallbackPageStreams: (page: PdfPageModel, glyphHexSink: Set<string>, lookupGs: (alpha: number) => string) => string[]
): Uint8Array | null {
  if (!pages.some((pgItem) => isPageBodyUnmutatedFromNativeSource(pgItem) && Boolean(resolvePageSourcePdfBytes(pgItem, fallbackOriginalBytes)))) {
    return null;
  }
  const encoder = new TextEncoder();
  const normRot = (((targetRotationDeg % 360) + 360) % 360);
  const { reservedPageIds, allocObjId } = createReservedPageIdAllocator(pages.length);
  const alphaCatalog = collectCustomAlphaGsEntries(pages);
  const objects: BinaryPdfObjectSpec[] = [];
  const extraGsRefs = Array.from(alphaCatalog.values(), (gsItem) => {
    const gsId = allocObjId();
    objects.push({ objId: gsId, dictInnerText: `/Type /ExtGState /CA ${gsItem.alphaVal} /ca ${gsItem.alphaVal}` });
    return `${gsItem.gsName} ${gsId} 0 R`;
  });
  const glyphHexSet = new Set<string>(["0020"]);
  const ctx: IncrementalOverlayBuildCtx = {
    pagesLen: pages.length, normDelta: 0, watermarkOp: buildWatermarkVectorOp(watermarkText, glyphHexSet, INCREMENTAL_RES),
    hideAnnotations, resIds: { f1: 3, f2: 4, gs: 7 }, extraGsRefs,
    lookupGs: (alphaVal) => alphaCatalog.get(Math.max(1, Math.min(99, Math.round(alphaVal * 100))))?.gsName ?? "/WoGS1",
    glyphHexSet, allocObjId, encoder, pagesRootObjId: 2, isCleanRebuild: true
  };
  const sessionsByBytes = new Map<Uint8Array, SourceCloneSession>();
  const pageRefs: string[] = [];
  const allRootFormRefs: string[] = [];
  pages.forEach((pageModel, pageIdx) => {
    cloneOrRenderSingleMergedPage(
      pageModel, pageIdx, reservedPageIds[pageIdx]!, fallbackOriginalBytes, normRot,
      sessionsByBytes, renderFallbackPageStreams, ctx, pageRefs, allRootFormRefs, objects
    );
  });
  appendMergedPdfCoreObjects(objects, pageRefs, allRootFormRefs, glyphHexSet, encoder);
  return assembleBinaryPdf14Document(objects, 1, trailingModelComment);
}
