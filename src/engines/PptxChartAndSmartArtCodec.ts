import type { WppStageLayer } from "./WppPresentationCanvas";
import {
  parseXmlTagExtCxCy,
  parseXmlTagOffXY,
  resolveDrawingMlColorHex,
  resolveMajorOrMinorThemeFont,
  type PptxThemeMasterContext
} from "./PptxThemeAndMasterCodec";
import { mapOoxmlPrstToWppPreset, parseOoxmlRichParagraphs } from "./WppTableAndShapePresetsCodec";
import { type PptxRelEntry, resolveRelativeOpcTarget } from "./PptxHyperlinkAndLayoutCodec";
import { sanitizeXml10Text } from "./Xml10Sanitizer";

const SCHEMA_ROOT = "http://schemas.openxmlformats.org";
const NS_DML = `${SCHEMA_ROOT}/drawingml/2006/main`;
const NS_CHART = `${SCHEMA_ROOT}/drawingml/2006/chart`;
const NS_DGM = `${SCHEMA_ROOT}/drawingml/2006/diagram`;
const NS_REL_DOC = `${SCHEMA_ROOT}/officeDocument/2006/relationships`;
export const REL_CHART = `${NS_REL_DOC}/chart`;
const REL_DGM_DATA = `${NS_REL_DOC}/diagramData`;
const REL_DGM_LAYOUT = `${NS_REL_DOC}/diagramLayout`;
const REL_DGM_STYLE = `${NS_REL_DOC}/diagramQuickStyle`;
const REL_DGM_COLORS = `${NS_REL_DOC}/diagramColors`;
export const MIME_CHART_XML = "application/vnd.openxmlformats-officedocument.drawingml.chart+xml";
const MIME_DGM_DATA = "application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml";
const MIME_DGM_LAYOUT = "application/vnd.openxmlformats-officedocument.drawingml.diagramLayout+xml";
const MIME_DGM_STYLE = "application/vnd.openxmlformats-officedocument.drawingml.diagramStyle+xml";
const MIME_DGM_COLORS = "application/vnd.openxmlformats-officedocument.drawingml.diagramColors+xml";
const EMU_PER_PX_FALLBACK = 9525;

export interface WppChartSeriesEntry {
  name: string;
  values: number[];
}

export interface WppSmartArtPartsSnapshot {
  dmXml?: string;
  loXml?: string;
  qsXml?: string;
  csXml?: string;
  drawingXml?: string;
}

export interface PptxExportExtraXmlPart {
  fileName: string;
  contentType: string;
  xmlContent: string;
}

export interface PptxFrameBoxPx {
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
  rotationDeg?: number;
  flipX?: boolean;
  flipY?: boolean;
}

function escapeXmlChart(rawStr: string): string {
  return sanitizeXml10Text(rawStr)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unescapeXmlChart(encoded: string): string {
  return encoded
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function extractXmlTextNodesJoined(xmlFragment: string, tagPattern: string): string {
  const parts: string[] = [];
  const regex = new RegExp(`<${tagPattern}\\b[^>]*>([\\s\\S]*?)<\\/${tagPattern}>`, "gi");
  for (const hit of xmlFragment.matchAll(regex)) {
    parts.push(unescapeXmlChart(hit[1] ?? ""));
  }
  return parts.join("").trim();
}

export function detectOoxmlChartKind(chartXml: string): string {
  const barChunk = chartXml.match(/<c:bar(?:3D)?Chart\b[^>]*>([\s\S]*?)<\/c:bar(?:3D)?Chart>/i)?.[1];
  if (barChunk !== undefined) {
    return /<c:barDir\b[^>]*\bval="bar"/i.test(barChunk) ? "bar" : "column";
  }
  if (/<c:line(?:3D)?Chart\b/i.test(chartXml)) return "line";
  if (/<c:(?:pie|pie3D|doughnut|ofPie)Chart\b/i.test(chartXml)) return "pie";
  if (/<c:area(?:3D)?Chart\b/i.test(chartXml)) return "area";
  if (/<c:radarChart\b/i.test(chartXml)) return "radar";
  if (/<c:scatterChart\b/i.test(chartXml)) return "scatter";
  if (/<c:bubbleChart\b/i.test(chartXml)) return "bubble";
  if (/<c:stockChart\b/i.test(chartXml)) return "stock";
  return "column";
}

function extractChartTitleText(chartXml: string): string | undefined {
  const plotStripped = chartXml.replace(/<c:plotArea\b[\s\S]*?<\/c:plotArea>/gi, "");
  const titleBlock = plotStripped.match(/<c:title\b[^>]*>([\s\S]*?)<\/c:title>/i)?.[1];
  if (!titleBlock) return undefined;
  const richTxt = extractXmlTextNodesJoined(titleBlock, "a:t");
  if (richTxt) return richTxt;
  const cachedTxt = extractXmlTextNodesJoined(titleBlock, "c:v");
  return cachedTxt || undefined;
}

function extractIndexedPtValues(blockXml: string): string[] {
  const indexedItems: Array<{ idx: number; val: string }> = [];
  let seq = 0;
  for (const ptHit of blockXml.matchAll(/<c:pt\b([^>]*)>([\s\S]*?)<\/c:pt>/gi)) {
    const idxAttr = ptHit[1]?.match(/\bidx="(\d+)"/i)?.[1];
    const ptIdx = idxAttr !== undefined ? Number.parseInt(idxAttr, 10) : seq;
    seq += 1;
    const rawVal = ptHit[2]?.match(/<c:v\b[^>]*>([\s\S]*?)<\/c:v>/i)?.[1];
    if (rawVal !== undefined) {
      indexedItems.push({ idx: ptIdx, val: unescapeXmlChart(rawVal.trim()) });
    }
  }
  indexedItems.sort((leftItem, rightItem) => leftItem.idx - rightItem.idx);
  return indexedItems.map((item) => item.val);
}

export function parseChartSeriesCollection(chartXml: string): {
  categories: string[];
  seriesList: WppChartSeriesEntry[];
} {
  let categories: string[] = [];
  const seriesList: WppChartSeriesEntry[] = [];
  let serIndex = 1;
  for (const serMatch of chartXml.matchAll(/<c:ser\b[^>]*>([\s\S]*?)<\/c:ser>/gi)) {
    const serXml = serMatch[1] ?? "";
    const txXml = serXml.match(/<c:tx\b[^>]*>([\s\S]*?)<\/c:tx>/i)?.[1] ?? "";
    const serName = extractXmlTextNodesJoined(txXml, "c:v") || extractXmlTextNodesJoined(txXml, "a:t") || `Series ${serIndex}`;
    serIndex += 1;
    if (categories.length === 0) {
      const catXml = serXml.match(/<c:(?:cat|xVal)\b[^>]*>([\s\S]*?)<\/c:(?:cat|xVal)>/i)?.[1] ?? "";
      const parsedCats = extractIndexedPtValues(catXml);
      if (parsedCats.length > 0) categories = parsedCats;
    }
    const valXml = serXml.match(/<c:(?:val|yVal)\b[^>]*>([\s\S]*?)<\/c:(?:val|yVal)>/i)?.[1] ?? "";
    const numValues = extractIndexedPtValues(valXml)
      .map((rawVal) => Number.parseFloat(rawVal))
      .filter((numVal) => Number.isFinite(numVal));
    seriesList.push({ name: serName, values: numValues });
  }
  return { categories, seriesList };
}

export function parseGraphicFrameChartLayer(opts: {
  frameXml: string;
  seq: number;
  slidePath: string;
  relsById: ReadonlyMap<string, PptxRelEntry>;
  archiveMap: ReadonlyMap<string, Uint8Array>;
  decoder: TextDecoder;
  rectPx: PptxFrameBoxPx;
  descrMeta: Partial<WppStageLayer>;
  actionTarget?: string;
  groupId?: string;
  parentGroupStack?: string[];
}): WppStageLayer | null {
  const chartRelId = opts.frameXml.match(/<c:chart\b[^>]*\br:id="([^"]+)"/i)?.[1];
  if (!chartRelId) return null;
  const relEntry = opts.relsById.get(chartRelId);
  const chartPath = relEntry ? resolveRelativeOpcTarget(opts.slidePath, relEntry.target) : "";
  const chartBytes = chartPath ? opts.archiveMap.get(chartPath) : undefined;
  if (!chartBytes) return null;
  const rawChartXml = opts.decoder.decode(chartBytes);
  const chartType = detectOoxmlChartKind(rawChartXml);
  const chartTitle = extractChartTitleText(rawChartXml);
  const { categories, seriesList } = parseChartSeriesCollection(rawChartXml);
  const primaryVals = seriesList[0]?.values ?? [];
  const labelHead = chartTitle ? `${chartTitle} [${chartType}]` : `Chart [${chartType}]`;
  const summaryParts = seriesList.map((ser) => `${ser.name}: ${ser.values.join(", ")}`);
  const catHint = categories.length > 0 ? ` (${categories.join("/")})` : "";
  return {
    layerId: opts.descrMeta.layerId || `imp-chart-${opts.seq}`,
    layerKind: "shape",
    mediaKind: "chart",
    chartType,
    ...(chartTitle ? { chartTitle } : {}),
    ...(categories.length > 0 ? { chartCategories: categories } : {}),
    ...(seriesList.length > 0 ? { chartSeriesList: seriesList } : {}),
    ...(primaryVals.length > 0 ? { chartDataSeries: primaryVals } : {}),
    rawChartXml,
    groupId: opts.descrMeta.groupId ?? opts.groupId,
    ...(opts.parentGroupStack && opts.parentGroupStack.length > 0 ? { parentGroupStack: [...opts.parentGroupStack] } : {}),
    ...(opts.actionTarget ? { actionTarget: opts.actionTarget } : {}),
    ...opts.rectPx,
    fillHex: "#f8fafc",
    borderHex: "#2563eb",
    textColor: "#1e3a8a",
    textContent: `📊 ${labelHead}${catHint} ${summaryParts.join(" | ")}`.trim(),
    ...opts.descrMeta
  };
}

function buildSingleChartSerXml(
  serItem: WppChartSeriesEntry,
  serIdx: number,
  categories: readonly string[],
  isScatter: boolean
): string {
  const safeVals = serItem.values.length > 0 ? serItem.values : [0];
  const safeCats = categories.length >= safeVals.length
    ? categories
    : safeVals.map((_unused, idx) => categories[idx] ?? `Cat ${idx + 1}`);
  const txXml = `<c:tx><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${escapeXmlChart(serItem.name || `Series ${serIdx + 1}`)}</c:v></c:pt></c:strCache></c:strRef></c:tx>`;
  if (isScatter) {
    const xPts = safeVals.map((_unused, idx) => `<c:pt idx="${idx}"><c:v>${idx + 1}</c:v></c:pt>`).join("");
    const yPts = safeVals.map((valItem, idx) => `<c:pt idx="${idx}"><c:v>${valItem}</c:v></c:pt>`).join("");
    return `<c:ser><c:idx val="${serIdx}"/><c:order val="${serIdx}"/>${txXml}<c:xVal><c:numRef><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${safeVals.length}"/>${xPts}</c:numCache></c:numRef></c:xVal><c:yVal><c:numRef><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${safeVals.length}"/>${yPts}</c:numCache></c:numRef></c:yVal></c:ser>`;
  }
  const catPts = safeVals.map((_unused, idx) => `<c:pt idx="${idx}"><c:v>${escapeXmlChart(safeCats[idx] ?? `Q${idx + 1}`)}</c:v></c:pt>`).join("");
  const valPts = safeVals.map((valItem, idx) => `<c:pt idx="${idx}"><c:v>${valItem}</c:v></c:pt>`).join("");
  const catXml = `<c:cat><c:strRef><c:strCache><c:ptCount val="${safeVals.length}"/>${catPts}</c:strCache></c:strRef></c:cat>`;
  const valXml = `<c:val><c:numRef><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${safeVals.length}"/>${valPts}</c:numCache></c:numRef></c:val>`;
  return `<c:ser><c:idx val="${serIdx}"/><c:order val="${serIdx}"/>${txXml}${catXml}${valXml}</c:ser>`;
}

function buildPlotAreaChartElementXml(chartType: string, serNodesXml: string): string {
  const norm = chartType.toLowerCase();
  if (norm === "pie") {
    return `<c:pieChart><c:varyColors val="1"/>${serNodesXml}</c:pieChart>`;
  }
  const axisPair = `<c:axId val="101"/><c:axId val="102"/>`;
  const catAx = `<c:catAx><c:axId val="101"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="102"/></c:catAx>`;
  const valAx = `<c:valAx><c:axId val="102"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:crossAx val="101"/></c:valAx>`;
  if (norm === "line" || norm === "stock") {
    return `<c:lineChart><c:grouping val="standard"/>${serNodesXml}${axisPair}</c:lineChart>${catAx}${valAx}`;
  }
  if (norm === "area") {
    return `<c:areaChart><c:grouping val="standard"/>${serNodesXml}${axisPair}</c:areaChart>${catAx}${valAx}`;
  }
  if (norm === "radar") {
    return `<c:radarChart><c:radarStyle val="marker"/>${serNodesXml}${axisPair}</c:radarChart>${catAx}${valAx}`;
  }
  if (norm === "scatter" || norm === "bubble") {
    const xValAx = catAx.replace(/<c:catAx>/, "<c:valAx>").replace(/<\/c:catAx>/, "</c:valAx>");
    return `<c:scatterChart><c:scatterStyle val="lineMarker"/>${serNodesXml}${axisPair}</c:scatterChart>${xValAx}${valAx}`;
  }
  const barDir = norm === "bar" ? "bar" : "col";
  return `<c:barChart><c:barDir val="${barDir}"/><c:grouping val="clustered"/>${serNodesXml}${axisPair}</c:barChart>${catAx}${valAx}`;
}

export function buildStandardOoxmlChartSpaceXml(layer: WppStageLayer): string {
  if (layer.rawChartXml && layer.rawChartXml.trim().length > 0) {
    return layer.rawChartXml;
  }
  const chartType = layer.chartType ?? "column";
  const isScatter = chartType === "scatter" || chartType === "bubble";
  const fallbackVals = layer.chartDataSeries && layer.chartDataSeries.length > 0 ? layer.chartDataSeries : [45, 72, 60, 88];
  const seriesList: WppChartSeriesEntry[] =
    layer.chartSeriesList && layer.chartSeriesList.length > 0
      ? layer.chartSeriesList
      : [{ name: "Series 1", values: [...fallbackVals] }];
  const categories = layer.chartCategories && layer.chartCategories.length > 0
    ? layer.chartCategories
    : fallbackVals.map((_unused, idx) => `Q${idx + 1}`);
  const serNodesXml = seriesList.map((ser, idx) => buildSingleChartSerXml(ser, idx, categories, isScatter)).join("");
  const plotInner = buildPlotAreaChartElementXml(chartType, serNodesXml);
  const titleText = layer.chartTitle || "";
  const titleXml = titleText
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXmlChart(titleText)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>`
    : `<c:autoTitleDeleted val="1"/>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace xmlns:c="${NS_CHART}" xmlns:a="${NS_DML}" xmlns:r="${NS_REL_DOC}"><c:chart>${titleXml}<c:plotArea><c:layout/>${plotInner}</c:plotArea><c:legend><c:legendPos val="r"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/></c:chart></c:chartSpace>`;
}

export function buildChartGraphicFrameExportXml(opts: {
  shapeId: number;
  posEmu: { left: number; top: number; width: number; height: number };
  xfrmXml: string;
  descrAttr: string;
  hlinkXml: string;
  layer: WppStageLayer;
  slideRels: string[];
  extraParts: PptxExportExtraXmlPart[];
  nextChartIndex: () => number;
}): string {
  const chartIdx = opts.nextChartIndex();
  const relId = `rIdChart${chartIdx}`;
  const partPath = `ppt/charts/chart${chartIdx}.xml`;
  opts.slideRels.push(`<Relationship Id="${relId}" Type="${REL_CHART}" Target="../charts/chart${chartIdx}.xml"/>`);
  opts.extraParts.push({
    fileName: partPath,
    contentType: MIME_CHART_XML,
    xmlContent: buildStandardOoxmlChartSpaceXml(opts.layer)
  });
  const pXfrm = opts.xfrmXml.replace(/^<a:xfrm/, "<p:xfrm").replace(/<\/a:xfrm>$/, "</p:xfrm>");
  const cnvPrXml = opts.hlinkXml
    ? `<p:cNvPr id="${opts.shapeId}" name="Chart ${opts.shapeId}"${opts.descrAttr}>${opts.hlinkXml}</p:cNvPr>`
    : `<p:cNvPr id="${opts.shapeId}" name="Chart ${opts.shapeId}"${opts.descrAttr}/>`;
  return `<p:graphicFrame><p:nvGraphicFramePr>${cnvPrXml}<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${pXfrm}<a:graphic><a:graphicData uri="${NS_CHART}"><c:chart xmlns:c="${NS_CHART}" xmlns:r="${NS_REL_DOC}" r:id="${relId}"/></a:graphicData></a:graphic></p:graphicFrame>`;
}

function findSmartArtDrawingXml(
  frameXml: string,
  slideRawXml: string,
  dmXml: string | undefined,
  slidePath: string,
  relsById: ReadonlyMap<string, PptxRelEntry>,
  archiveMap: ReadonlyMap<string, Uint8Array>,
  decoder: TextDecoder
): string | undefined {
  const dspRelFromDm = dmXml?.match(/<dsp:dataModelExt\b[^>]*\brelId="([^"]+)"/i)?.[1];
  const dspRelFromFrame = frameXml.match(/<dsp:drawing\b[^>]*\br:id="([^"]+)"/i)?.[1];
  const dspRelFromSlide = slideRawXml.match(/<dsp:drawing\b[^>]*\br:id="([^"]+)"/i)?.[1];
  const directId = dspRelFromDm ?? dspRelFromFrame ?? dspRelFromSlide;
  if (directId) {
    const entry = relsById.get(directId);
    const targetPath = entry ? resolveRelativeOpcTarget(slidePath, entry.target) : "";
    const rawBytes = targetPath ? archiveMap.get(targetPath) : undefined;
    if (rawBytes) return decoder.decode(rawBytes);
  }
  for (const relItem of relsById.values()) {
    if (relItem.type.toLowerCase().includes("diagramdrawing") || /diagrams\/drawing\d*\.xml$/i.test(relItem.target)) {
      const targetPath = resolveRelativeOpcTarget(slidePath, relItem.target);
      const rawBytes = targetPath ? archiveMap.get(targetPath) : undefined;
      if (rawBytes) return decoder.decode(rawBytes);
    }
  }
  return undefined;
}

function collectSmartArtParts(
  relIdsAttrs: string,
  frameXml: string,
  slideRawXml: string,
  slidePath: string,
  relsById: ReadonlyMap<string, PptxRelEntry>,
  archiveMap: ReadonlyMap<string, Uint8Array>,
  decoder: TextDecoder
): WppSmartArtPartsSnapshot {
  const readRelXml = (attrName: string): string | undefined => {
    const relId = relIdsAttrs.match(new RegExp(`\\br:${attrName}="([^"]+)"`, "i"))?.[1];
    const relEntry = relId ? relsById.get(relId) : undefined;
    const partPath = relEntry ? resolveRelativeOpcTarget(slidePath, relEntry.target) : "";
    const bytes = partPath ? archiveMap.get(partPath) : undefined;
    return bytes ? decoder.decode(bytes) : undefined;
  };
  const dmXml = readRelXml("dm");
  const loXml = readRelXml("lo");
  const qsXml = readRelXml("qs");
  const csXml = readRelXml("cs");
  const drawingXml = findSmartArtDrawingXml(frameXml, slideRawXml, dmXml, slidePath, relsById, archiveMap, decoder);
  return { dmXml, loXml, qsXml, csXml, drawingXml };
}

function parseSingleDspShapeNode(
  spBody: string,
  frameRect: PptxFrameBoxPx,
  seq: number,
  childIdx: number,
  partsSnap: WppSmartArtPartsSnapshot,
  groupId: string,
  parentStack: string[] | undefined,
  themeCtx?: PptxThemeMasterContext,
  clrMap?: Readonly<Record<string, string>>
): WppStageLayer | null {
  const scaleX = themeCtx?.emuPerPxX ?? EMU_PER_PX_FALLBACK;
  const scaleY = themeCtx?.emuPerPxY ?? EMU_PER_PX_FALLBACK;
  const spPr = spBody.match(/<dsp:spPr\b[^>]*>([\s\S]*?)<\/dsp:spPr>/i)?.[1] ?? spBody;
  const offM = parseXmlTagOffXY(spPr, "a:off");
  const extM = parseXmlTagExtCxCy(spPr, "a:ext");
  if (!offM && !extM && !/<a:t\b/i.test(spBody)) return null;
  const widthPx = extM && extM.cx > 0 ? Math.max(24, Math.round(extM.cx / scaleX)) : Math.max(64, Math.round(frameRect.widthPx * 0.4));
  const heightPx = extM && extM.cy > 0 ? Math.max(24, Math.round(extM.cy / scaleY)) : 48;
  const rawLeftPx = offM ? Math.round(offM.x / scaleX) : frameRect.leftPx + childIdx * 24;
  const rawTopPx = offM ? Math.round(offM.y / scaleY) : frameRect.topPx + childIdx * 24;
  const mappedPrst = mapOoxmlPrstToWppPreset(spPr.match(/<a:prstGeom\b[^>]*\bprst="([^"]+)"/i)?.[1] ?? "roundRect", false);
  const lnBody = spPr.match(/<a:ln\b[^>]*>([\s\S]*?)<\/a:ln>/i)?.[1] ?? "";
  const borderHex = resolveDrawingMlColorHex(lnBody, themeCtx, clrMap) ?? "#2563eb";
  const fillHex = resolveDrawingMlColorHex(spPr.replace(/<a:ln\b[\s\S]*?<\/a:ln>/gi, ""), themeCtx, clrMap) ?? "#eff6ff";
  const richParas = parseOoxmlRichParagraphs(spBody, themeCtx, clrMap);
  const plainTxt = richParas.map((para) => para.runs.map((run) => run.text).join("")).join("\n");
  const rawFace = spBody.match(/<a:(?:latin|ea)\b[^>]*\btypeface="([^"]+)"/i)?.[1];
  const fontFamily = resolveMajorOrMinorThemeFont(rawFace ? unescapeXmlChart(rawFace) : undefined, themeCtx);
  return {
    layerId: `imp-dgm-${seq}-${childIdx + 1}`, layerKind: "shape", shapePreset: mappedPrst.shapePreset,
    ...(mappedPrst.rawOoxmlPreset ? { rawOoxmlPreset: mappedPrst.rawOoxmlPreset } : {}),
    leftPx: rawLeftPx, topPx: rawTopPx, widthPx, heightPx, fillHex, borderHex,
    ...(fontFamily ? { fontFamily } : {}), textContent: plainTxt,
    ...(richParas.length > 0 ? { richParagraphs: richParas } : {}), smartArtKind: "drawing",
    ...(childIdx === 0 ? { rawSmartArtParts: partsSnap } : {}), groupId,
    ...(parentStack ? { parentGroupStack: [...parentStack] } : {})
  };
}

function parseDspShapeLayersFromDrawingXml(
  drawingXml: string,
  frameRect: PptxFrameBoxPx,
  seq: number,
  partsSnap: WppSmartArtPartsSnapshot,
  themeCtx?: PptxThemeMasterContext,
  clrMap?: Readonly<Record<string, string>>,
  outerGroupId?: string,
  outerParentStack?: string[]
): WppStageLayer[] {
  const dgmGroupId = `imp-smartart-grp-${seq}`;
  const groupId = outerGroupId ?? dgmGroupId;
  const parentStack = outerGroupId ? [...(outerParentStack ?? []), dgmGroupId] : undefined;
  const outLayers: WppStageLayer[] = [];
  for (const spHit of drawingXml.matchAll(/<dsp:sp\b[^>]*>([\s\S]*?)<\/dsp:sp>/gi)) {
    const parsedLayer = parseSingleDspShapeNode(
      spHit[1] ?? "", frameRect, seq, outLayers.length, partsSnap, groupId, parentStack, themeCtx, clrMap
    );
    if (parsedLayer) outLayers.push(parsedLayer);
  }
  if (outLayers.length === 1 && !outerGroupId) outLayers[0].groupId = undefined;
  return outLayers;
}

export function extractSmartArtDataPtTexts(dmXml: string): string[] {
  const ptListChunk = dmXml.match(/<dgm:ptLi?st\b[^>]*>([\s\S]*?)<\/dgm:ptLi?st>/i)?.[1] ?? dmXml;
  const texts: string[] = [];
  for (const ptHit of ptListChunk.matchAll(/<dgm:pt\b([^>]*?)(?:\/>|>([\s\S]*?)<\/dgm:pt>)/gi)) {
    const ptInner = ptHit[2];
    if (!ptInner) continue;
    const ptType = (ptHit[1]?.match(/\btype="([^"]+)"/i)?.[1] ?? "node").toLowerCase();
    if (ptType === "partrans" || ptType === "sibtrans" || ptType === "pres") continue;
    const tBody = ptInner.match(/<dgm:t\b[^>]*>([\s\S]*?)<\/dgm:t>/i)?.[1] ?? "";
    const paraTexts: string[] = [];
    for (const pMatch of tBody.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi)) {
      const lineStr = extractXmlTextNodesJoined(pMatch[1] ?? "", "a:t");
      if (lineStr) paraTexts.push(lineStr);
    }
    const joined = paraTexts.join("\n").trim();
    if (joined) texts.push(joined);
  }
  return texts;
}

export function parseGraphicFrameSmartArtLayers(opts: {
  frameXml: string;
  slideRawXml: string;
  seq: number;
  slidePath: string;
  relsById: ReadonlyMap<string, PptxRelEntry>;
  archiveMap: ReadonlyMap<string, Uint8Array>;
  decoder: TextDecoder;
  rectPx: PptxFrameBoxPx;
  descrMeta: Partial<WppStageLayer>;
  actionTarget?: string;
  themeCtx?: PptxThemeMasterContext;
  clrMap?: Readonly<Record<string, string>>;
  groupId?: string;
  parentGroupStack?: string[];
}): WppStageLayer[] {
  const relIdsAttrs = opts.frameXml.match(/<dgm:relIds\b([^>]*)\/?>/i)?.[1];
  if (!relIdsAttrs) return [];
  const partsSnap = collectSmartArtParts(relIdsAttrs, opts.frameXml, opts.slideRawXml, opts.slidePath, opts.relsById, opts.archiveMap, opts.decoder);
  if (partsSnap.drawingXml) {
    const drawingLayers = parseDspShapeLayersFromDrawingXml(
      partsSnap.drawingXml, opts.rectPx, opts.seq, partsSnap, opts.themeCtx, opts.clrMap, opts.groupId, opts.parentGroupStack
    );
    if (drawingLayers.length > 0) return drawingLayers;
  }
  const nodeTexts = partsSnap.dmXml ? extractSmartArtDataPtTexts(partsSnap.dmXml) : [];
  if (nodeTexts.length === 0 && !partsSnap.dmXml) return [];
  return [{
    layerId: opts.descrMeta.layerId || `imp-smartart-${opts.seq}`, layerKind: "shape", shapePreset: "roundRect",
    ...opts.rectPx, fillHex: "#eff6ff", borderHex: "#2563eb", textColor: "#1e3a8a",
    smartArtKind: "data", smartArtNodes: nodeTexts, rawSmartArtParts: partsSnap, textContent: nodeTexts.join("\n"),
    groupId: opts.descrMeta.groupId ?? opts.groupId,
    ...(opts.parentGroupStack && opts.parentGroupStack.length > 0 ? { parentGroupStack: [...opts.parentGroupStack] } : {}),
    ...(opts.actionTarget ? { actionTarget: opts.actionTarget } : {}),
    ...opts.descrMeta
  }];
}

export function buildSmartArtGraphicFrameExportXml(opts: {
  shapeId: number;
  xfrmXml: string;
  descrAttr: string;
  hlinkXml: string;
  layer: WppStageLayer;
  slideRels: string[];
  extraParts: PptxExportExtraXmlPart[];
  nextDiagramIndex: () => number;
}): string {
  const dgmIdx = opts.nextDiagramIndex();
  const snap = opts.layer.rawSmartArtParts ?? {};
  const dmXml = snap.dmXml ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><dgm:dataModel xmlns:dgm="${NS_DGM}" xmlns:a="${NS_DML}"><dgm:ptLst/></dgm:dataModel>`;
  const loXml = snap.loXml ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><dgm:layoutDef xmlns:dgm="${NS_DGM}"/>`;
  const qsXml = snap.qsXml ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><dgm:styleLbl xmlns:dgm="${NS_DGM}"/>`;
  const csXml = snap.csXml ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><dgm:colorsDef xmlns:dgm="${NS_DGM}"/>`;
  opts.extraParts.push(
    { fileName: `ppt/diagrams/data${dgmIdx}.xml`, contentType: MIME_DGM_DATA, xmlContent: dmXml },
    { fileName: `ppt/diagrams/layout${dgmIdx}.xml`, contentType: MIME_DGM_LAYOUT, xmlContent: loXml },
    { fileName: `ppt/diagrams/quickStyle${dgmIdx}.xml`, contentType: MIME_DGM_STYLE, xmlContent: qsXml },
    { fileName: `ppt/diagrams/colors${dgmIdx}.xml`, contentType: MIME_DGM_COLORS, xmlContent: csXml }
  );
  opts.slideRels.push(
    `<Relationship Id="rIdDgmDm${dgmIdx}" Type="${REL_DGM_DATA}" Target="../diagrams/data${dgmIdx}.xml"/>`,
    `<Relationship Id="rIdDgmLo${dgmIdx}" Type="${REL_DGM_LAYOUT}" Target="../diagrams/layout${dgmIdx}.xml"/>`,
    `<Relationship Id="rIdDgmQs${dgmIdx}" Type="${REL_DGM_STYLE}" Target="../diagrams/quickStyle${dgmIdx}.xml"/>`,
    `<Relationship Id="rIdDgmCs${dgmIdx}" Type="${REL_DGM_COLORS}" Target="../diagrams/colors${dgmIdx}.xml"/>`
  );
  const pXfrm = opts.xfrmXml.replace(/^<a:xfrm/, "<p:xfrm").replace(/<\/a:xfrm>$/, "</p:xfrm>");
  const cnvPrXml = opts.hlinkXml
    ? `<p:cNvPr id="${opts.shapeId}" name="Diagram ${opts.shapeId}"${opts.descrAttr}>${opts.hlinkXml}</p:cNvPr>`
    : `<p:cNvPr id="${opts.shapeId}" name="Diagram ${opts.shapeId}"${opts.descrAttr}/>`;
  return `<p:graphicFrame><p:nvGraphicFramePr>${cnvPrXml}<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${pXfrm}<a:graphic><a:graphicData uri="${NS_DGM}"><dgm:relIds xmlns:dgm="${NS_DGM}" xmlns:r="${NS_REL_DOC}" r:dm="rIdDgmDm${dgmIdx}" r:lo="rIdDgmLo${dgmIdx}" r:qs="rIdDgmQs${dgmIdx}" r:cs="rIdDgmCs${dgmIdx}"/></a:graphicData></a:graphic></p:graphicFrame>`;
}
