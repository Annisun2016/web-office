import type {
  WppSlideData,
  WppSlideLayoutType,
  WppSlideMasterConfig,
  WppStageLayer
} from "./WppPresentationCanvas";
import { wrapGroupedLayerXmlNodes } from "./PptxThemeAndMasterCodec";
import { sanitizeXml10Text } from "./Xml10Sanitizer";

const SCHEMA_ROOT = "http://schemas.openxmlformats.org";
const NS_DML = `${SCHEMA_ROOT}/drawingml/2006/main`;
const NS_PML = `${SCHEMA_ROOT}/presentationml/2006/main`;
const NS_REL_DOC = `${SCHEMA_ROOT}/officeDocument/2006/relationships`;
export const REL_HYPERLINK = `${NS_REL_DOC}/hyperlink`;
const REL_SLIDE = `${NS_REL_DOC}/slide`;
const REL_SLIDE_LAYOUT = `${NS_REL_DOC}/slideLayout`;

export interface PptxRelEntry {
  id: string;
  type: string;
  target: string;
  targetMode?: string;
}

export interface PptxExportLayoutSpec {
  layoutType: WppSlideLayoutType;
  layoutIndex: number;
  ooxmlType: string;
  displayName: string;
}

export interface PptxExportLayoutPlan {
  specs: PptxExportLayoutSpec[];
  layoutIndexByType: Map<WppSlideLayoutType, number>;
}

function escapeXmlAttr(rawText: string): string {
  return sanitizeXml10Text(rawText)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unescapeXmlAttr(encodedText: string): string {
  return encodedText
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

export function parseOpcRelsEntries(relsBytes?: Uint8Array): PptxRelEntry[] {
  const entries: PptxRelEntry[] = [];
  if (!relsBytes) return entries;
  const relsXml = new TextDecoder("utf-8").decode(relsBytes);
  for (const relHit of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/gi)) {
    const attrs = relHit[1] ?? "";
    const idVal = attrs.match(/\bId="([^"]+)"/i)?.[1];
    const typeVal = attrs.match(/\bType="([^"]+)"/i)?.[1] ?? "";
    const targetVal = attrs.match(/\bTarget="([^"]+)"/i)?.[1];
    const modeVal = attrs.match(/\bTargetMode="([^"]+)"/i)?.[1];
    if (idVal && targetVal !== undefined) {
      entries.push({
        id: idVal,
        type: typeVal,
        target: unescapeXmlAttr(targetVal),
        ...(modeVal ? { targetMode: modeVal } : {})
      });
    }
  }
  return entries;
}

export function resolveRelativeOpcTarget(sourcePartPath: string, rawTarget: string): string {
  const cleanTarget = rawTarget.trim();
  if (!cleanTarget) return "";
  if (cleanTarget.startsWith("/")) return cleanTarget.replace(/^\/+/, "");
  if (cleanTarget.startsWith("ppt/")) return cleanTarget;
  const baseSegments = sourcePartPath.replace(/^\/+/, "").split("/");
  baseSegments.pop();
  for (const seg of cleanTarget.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") baseSegments.pop();
    else baseSegments.push(seg);
  }
  return baseSegments.join("/");
}

export function normalizeShowJumpKeyword(rawTarget: string): string | null {
  const trimmed = rawTarget.trim().toLowerCase();
  const jumpParam = trimmed.match(/hlinkshowjump\?jump=([a-z]+)/i)?.[1];
  const token = jumpParam ?? trimmed;
  if (token === "next" || token === "nextslide" || token === "slide:next") return "nextslide";
  if (token === "prev" || token === "previous" || token === "prevslide" || token === "previousslide" || token === "slide:prev") {
    return "previousslide";
  }
  if (token === "first" || token === "firstslide" || token === "slide:first") return "firstslide";
  if (token === "last" || token === "lastslide" || token === "slide:last") return "lastslide";
  if (token === "end" || token === "endshow" || token === "exit" || token === "endslideshow") return "endshow";
  return null;
}

export function parseSlideJumpOneBasedTarget(rawTarget: string, totalSlides: number): number | null {
  const trimmed = rawTarget.trim();
  const pageMatch = trimmed.match(/^(?:slide:|#slide-|slide-|#)(\d+)$/i) ?? trimmed.match(/^(\d+)$/);
  if (!pageMatch) return null;
  const parsedPage = Number.parseInt(pageMatch[1], 10);
  if (!Number.isFinite(parsedPage) || parsedPage < 1) return null;
  return Math.min(Math.max(1, totalSlides), parsedPage);
}

export function resolvePptxHlinkClickTarget(
  xmlChunk: string,
  slidePath: string,
  relsById: ReadonlyMap<string, PptxRelEntry>,
  slideIdxByPath?: ReadonlyMap<string, number>
): string | undefined {
  const hlinkTag = xmlChunk.match(/<a:hlinkClick\b([^>]*?)(?:\/>|>[\s\S]*?<\/a:hlinkClick>)/i);
  if (!hlinkTag) return undefined;
  const attrs = hlinkTag[1] ?? "";
  const relId = attrs.match(/\br:id="([^"]*)"/i)?.[1] ?? "";
  const actionRaw = unescapeXmlAttr(attrs.match(/\baction="([^"]*)"/i)?.[1] ?? "");
  const showJump = normalizeShowJumpKeyword(actionRaw);
  if (showJump && !relId) return showJump;
  const relEntry = relId ? relsById.get(relId) : undefined;
  if (relEntry) {
    const isExternal = relEntry.targetMode?.toLowerCase() === "external" || /^(?:https?:|mailto:)/i.test(relEntry.target);
    if (isExternal) return relEntry.target.trim() || undefined;
    const targetOpcPath = resolveRelativeOpcTarget(slidePath, relEntry.target);
    const hitIdx = slideIdxByPath?.get(targetOpcPath);
    if (hitIdx !== undefined) return `slide:${hitIdx + 1}`;
    const numHit = targetOpcPath.match(/slides\/slide(\d+)\.xml$/i)?.[1];
    if (numHit) return `slide:${Number.parseInt(numHit, 10)}`;
  }
  return showJump ?? undefined;
}

export function extractCnvPrHlinkAction(
  nodeXml: string,
  slidePath: string,
  relsById: ReadonlyMap<string, PptxRelEntry>,
  slideIdxByPath?: ReadonlyMap<string, number>
): string | undefined {
  const cnvPrMatch = nodeXml.match(/<p:cNvPr\b[^>]*>([\s\S]*?)<\/p:cNvPr>/i);
  if (!cnvPrMatch) return undefined;
  return resolvePptxHlinkClickTarget(cnvPrMatch[1] ?? "", slidePath, relsById, slideIdxByPath);
}

export function buildPptxHlinkClickElementXml(
  rawTarget: string | undefined,
  totalSlides: number,
  slideRels: string[],
  nextHlinkSeq: () => number
): string {
  const trimmed = (rawTarget ?? "").trim();
  if (!trimmed) return "";
  const showJump = normalizeShowJumpKeyword(trimmed);
  if (showJump) {
    return `<a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=${showJump}"/>`;
  }
  const slideOneBased = parseSlideJumpOneBasedTarget(trimmed, totalSlides);
  if (slideOneBased !== null) {
    const relId = `rIdHlink${nextHlinkSeq()}`;
    slideRels.push(`<Relationship Id="${relId}" Type="${REL_SLIDE}" Target="../slides/slide${slideOneBased}.xml"/>`);
    return `<a:hlinkClick r:id="${relId}" action="ppaction://hlinksldjump"/>`;
  }
  const extRelId = `rIdHlink${nextHlinkSeq()}`;
  slideRels.push(
    `<Relationship Id="${extRelId}" Type="${REL_HYPERLINK}" Target="${escapeXmlAttr(trimmed)}" TargetMode="External"/>`
  );
  return `<a:hlinkClick r:id="${extRelId}"/>`;
}

const LAYOUT_META_BY_WPP_TYPE: Readonly<Record<WppSlideLayoutType, { ooxmlType: string; displayName: string }>> = {
  title: { ooxmlType: "title", displayName: "Title Slide" },
  titleAndContent: { ooxmlType: "obj", displayName: "Title and Content" },
  twoColumn: { ooxmlType: "twoObj", displayName: "Two Content" },
  titleOnly: { ooxmlType: "titleOnly", displayName: "Title Only" },
  blank: { ooxmlType: "blank", displayName: "Blank" }
};

export function mapOoxmlLayoutTypeToWppLayout(layoutXml?: string): WppSlideLayoutType | undefined {
  if (!layoutXml) return undefined;
  const rawType = layoutXml.match(/<p:sldLayout\b[^>]*\btype="([^"]+)"/i)?.[1]?.toLowerCase();
  if (!rawType) return undefined;
  if (rawType === "title" || rawType === "sechead") return "title";
  if (rawType === "twoobj" || rawType === "twotxtwoobj" || rawType === "twocoltx") return "twoColumn";
  if (rawType === "titleonly") return "titleOnly";
  if (rawType === "blank") return "blank";
  if (rawType === "obj" || rawType === "tx" || rawType === "chartandtx" || rawType === "txandchart" || rawType === "pictx") {
    return "titleAndContent";
  }
  return undefined;
}

export function buildPptxExportLayoutPlan(slides: readonly WppSlideData[]): PptxExportLayoutPlan {
  const specs: PptxExportLayoutSpec[] = [];
  const layoutIndexByType = new Map<WppSlideLayoutType, number>();
  const registerType = (layoutType: WppSlideLayoutType): void => {
    if (layoutIndexByType.has(layoutType)) return;
    const layoutIndex = specs.length + 1;
    const meta = LAYOUT_META_BY_WPP_TYPE[layoutType];
    layoutIndexByType.set(layoutType, layoutIndex);
    specs.push({ layoutType, layoutIndex, ooxmlType: meta.ooxmlType, displayName: meta.displayName });
  };
  for (const slideItem of slides) {
    registerType(slideItem.layoutType ?? "titleAndContent");
  }
  if (specs.length === 0) registerType("titleAndContent");
  return { specs, layoutIndexByType };
}

function buildPptxPlaceholderShapeXml(
  id: number,
  name: string,
  phType: string,
  phIdx: number | undefined,
  offX: number,
  offY: number,
  extCx: number,
  extCy: number
): string {
  const idxAttr = phIdx !== undefined ? ` idx="${phIdx}"` : "";
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${escapeXmlAttr(name)}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="${phType}"${idxAttr}/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${offX}" y="${offY}"/><a:ext cx="${extCx}" cy="${extCy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN"/></a:p></p:txBody></p:sp>`;
}

function buildPptxLayoutPlaceholderShapesXml(ooxmlType: string): string {
  if (ooxmlType === "blank") return "";
  const titleSp = buildPptxPlaceholderShapeXml(2, "Title 1", ooxmlType === "title" ? "ctrTitle" : "title", undefined, 457200, 274638, 8229600, 1143000);
  if (ooxmlType === "titleOnly") return titleSp;
  const bodyType = ooxmlType === "title" ? "subTitle" : "body";
  const bodySp = buildPptxPlaceholderShapeXml(3, "Content Placeholder 2", bodyType, 1, 457200, 1600200, 8229600, 4525963);
  return `${titleSp}${bodySp}`;
}

export function buildStandardSlideLayoutPartXml(spec: PptxExportLayoutSpec): string {
  const phShapes = buildPptxLayoutPlaceholderShapesXml(spec.ooxmlType);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout type="${spec.ooxmlType}" preserve="1" xmlns:a="${NS_DML}" xmlns:r="${NS_REL_DOC}" xmlns:p="${NS_PML}"><p:cSld name="${escapeXmlAttr(spec.displayName)}"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${phShapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
}

export function buildSlideMasterWithLayoutsXml(
  masterCfg: Readonly<WppSlideMasterConfig>,
  bgFillXml: string,
  layoutPlan: PptxExportLayoutPlan
): string {
  const bgXml = bgFillXml ? `<p:bg><p:bgPr>${bgFillXml}<a:effectLst/></p:bgPr></p:bg>` : "";
  const clrMap = `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>`;
  const layoutIds = layoutPlan.specs
    .map((spec) => `<p:sldLayoutId id="${2147483648 + spec.layoutIndex}" r:id="rIdLayout${spec.layoutIndex}"/>`)
    .join("");
  const layoutList = `<p:sldLayoutIdLst>${layoutIds}</p:sldLayoutIdLst>`;
  const txStyles = `<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles>`;
  const masterPh = buildPptxLayoutPlaceholderShapesXml("obj");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster xmlns:a="${NS_DML}" xmlns:r="${NS_REL_DOC}" xmlns:p="${NS_PML}"><p:cSld name="${escapeXmlAttr(masterCfg.masterName || "Office Theme")}">${bgXml}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${masterPh}</p:spTree></p:cSld>${clrMap}${layoutList}${txStyles}</p:sldMaster>`;
}

export function buildSlideMasterRelsWithLayoutsXml(layoutPlan: PptxExportLayoutPlan, nsRel: string, relTheme: string): string {
  const layoutRels = layoutPlan.specs
    .map((spec) => `<Relationship Id="rIdLayout${spec.layoutIndex}" Type="${REL_SLIDE_LAYOUT}" Target="../slideLayouts/slideLayout${spec.layoutIndex}.xml"/>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${nsRel}">${layoutRels}<Relationship Id="rIdTheme1" Type="${relTheme}" Target="../theme/theme1.xml"/></Relationships>`;
}

interface IndexedLayerWithGroupPath {
  layer: WppStageLayer;
  flatIdx: number;
  groupPath: string[];
}

function serializeGroupSubtreeAtDepth(
  items: readonly IndexedLayerWithGroupPath[],
  depth: number,
  renderLeaf: (layer: WppStageLayer, flatIdx: number) => string,
  emuPerPxX: number,
  emuPerPxY: number,
  nextShapeId: () => number,
  nextGroupSeq: () => number
): string[] {
  const groupCounts = new Map<string, number>();
  for (const entry of items) {
    const gidAtDepth = entry.groupPath[depth];
    if (gidAtDepth) groupCounts.set(gidAtDepth, (groupCounts.get(gidAtDepth) ?? 0) + 1);
  }
  const emittedGroups = new Set<string>();
  const outNodes: string[] = [];
  const minMembers = depth === 0 ? 2 : 1;
  for (const entry of items) {
    const gidAtDepth = entry.groupPath[depth];
    if (gidAtDepth && (groupCounts.get(gidAtDepth) ?? 0) >= minMembers) {
      if (emittedGroups.has(gidAtDepth)) continue;
      emittedGroups.add(gidAtDepth);
      const grpShapeId = nextShapeId();
      const subItems = items.filter((cand) => cand.groupPath[depth] === gidAtDepth);
      const childXmls = serializeGroupSubtreeAtDepth(
        subItems,
        depth + 1,
        renderLeaf,
        emuPerPxX,
        emuPerPxY,
        nextShapeId,
        nextGroupSeq
      );
      outNodes.push(
        wrapGroupedLayerXmlNodes(
          gidAtDepth,
          nextGroupSeq(),
          subItems.map((sub) => sub.layer),
          childXmls,
          emuPerPxX,
          emuPerPxY,
          grpShapeId
        )
      );
      continue;
    }
    outNodes.push(renderLeaf(entry.layer, entry.flatIdx));
  }
  return outNodes;
}

export function wrapNestedGroupedLayerTree(
  layers: readonly WppStageLayer[],
  renderLeaf: (layer: WppStageLayer, flatIdx: number) => string,
  emuPerPxX: number,
  emuPerPxY: number,
  nextShapeId: () => number
): string[] {
  const indexed: IndexedLayerWithGroupPath[] = layers.map((layerItem, idx) => ({
    layer: layerItem,
    flatIdx: idx,
    groupPath: layerItem.groupId ? [layerItem.groupId, ...(layerItem.parentGroupStack ?? [])] : []
  }));
  let groupSeq = 0;
  return serializeGroupSubtreeAtDepth(
    indexed,
    0,
    renderLeaf,
    emuPerPxX,
    emuPerPxY,
    nextShapeId,
    () => {
      groupSeq += 1;
      return groupSeq;
    }
  );
}
