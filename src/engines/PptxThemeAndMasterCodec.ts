import type { WppSlideMasterConfig, WppStageLayer } from "./WppPresentationCanvas";

export interface PptxPlaceholderInheritEntry {
  key: string;
  leftEmu?: number;
  topEmu?: number;
  cxEmu?: number;
  cyEmu?: number;
  fontSizePt?: number;
  textColorHex?: string;
}

export interface PptxThemeMasterContext {
  sldCxEmu: number;
  sldCyEmu: number;
  stageWidthPx: number;
  stageHeightPx: number;
  emuPerPxX: number;
  emuPerPxY: number;
  aspectRatio: "16:9" | "4:3";
  schemeColors: Record<string, string>;
  majorFont?: string;
  minorFont?: string;
  masterClrMap: Record<string, string>;
  masterBgHex?: string;
  masterTitlePt?: number;
  masterBodyPt?: number;
  masterTextColor?: string;
  masterPlaceholders: Map<string, PptxPlaceholderInheritEntry>;
  primaryMasterPath?: string;
  activeMasterPath?: string;
}

export interface PptxSlideInheritanceChain {
  clrMap: Record<string, string>;
  explicitSlideOrLayoutBgHex?: string;
  inheritedBgHex?: string;
  effectiveSlideBgHex?: string;
  placeholders: Map<string, PptxPlaceholderInheritEntry>;
}

const DEFAULT_SCHEME_COLORS: Readonly<Record<string, string>> = {
  dk1: "000000",
  lt1: "FFFFFF",
  dk2: "44546A",
  lt2: "E7E6E6",
  accent1: "4472C4",
  accent2: "ED7D31",
  accent3: "A5A5A5",
  accent4: "FFC000",
  accent5: "5B9BD5",
  accent6: "70AD47",
  hlink: "0563C1",
  folHlink: "954F72"
};

const DEFAULT_CLR_MAP: Readonly<Record<string, string>> = {
  bg1: "lt1",
  tx1: "dk1",
  bg2: "lt2",
  tx2: "dk2",
  accent1: "accent1",
  accent2: "accent2",
  accent3: "accent3",
  accent4: "accent4",
  accent5: "accent5",
  accent6: "accent6",
  hlink: "hlink",
  folHlink: "folHlink"
};

const PRESET_COLOR_HEX: Readonly<Record<string, string>> = {
  black: "000000",
  white: "FFFFFF",
  red: "FF0000",
  green: "008000",
  blue: "0000FF",
  yellow: "FFFF00",
  gray: "808080",
  grey: "808080",
  darkgray: "A9A9A9",
  lightgray: "D3D3D3",
  orange: "FFA500",
  navy: "000080"
};

function clampByte(val: number): number {
  return Math.max(0, Math.min(255, Math.round(val)));
}

function rgbToHslTuple(redByte: number, greenByte: number, blueByte: number): [number, number, number] {
  const red = redByte / 255;
  const green = greenByte / 255;
  const blue = blueByte / 255;
  const maxCh = Math.max(red, green, blue);
  const minCh = Math.min(red, green, blue);
  const lum = (maxCh + minCh) / 2;
  if (maxCh === minCh) return [0, 0, lum];
  const delta = maxCh - minCh;
  const sat = lum > 0.5 ? delta / (2 - maxCh - minCh) : delta / (maxCh + minCh);
  let hue = 0;
  if (maxCh === red) hue = (green - blue) / delta + (green < blue ? 6 : 0);
  else if (maxCh === green) hue = (blue - red) / delta + 2;
  else hue = (red - green) / delta + 4;
  return [hue / 6, sat, lum];
}

function hueToChannel(pVal: number, qVal: number, tInput: number): number {
  let normT = tInput;
  if (normT < 0) normT += 1;
  if (normT > 1) normT -= 1;
  if (normT < 1 / 6) return pVal + (qVal - pVal) * 6 * normT;
  if (normT < 1 / 2) return qVal;
  if (normT < 2 / 3) return pVal + (qVal - pVal) * (2 / 3 - normT) * 6;
  return pVal;
}

function hslToRgbHex(hue: number, sat: number, lum: number): string {
  const clampedLum = Math.max(0, Math.min(1, lum));
  if (sat === 0) {
    const grayHex = clampByte(clampedLum * 255).toString(16).padStart(2, "0");
    return `${grayHex}${grayHex}${grayHex}`.toUpperCase();
  }
  const qVal = clampedLum < 0.5 ? clampedLum * (1 + sat) : clampedLum + sat - clampedLum * sat;
  const pVal = 2 * clampedLum - qVal;
  const redHex = clampByte(hueToChannel(pVal, qVal, hue + 1 / 3) * 255).toString(16).padStart(2, "0");
  const greenHex = clampByte(hueToChannel(pVal, qVal, hue) * 255).toString(16).padStart(2, "0");
  const blueHex = clampByte(hueToChannel(pVal, qVal, hue - 1 / 3) * 255).toString(16).padStart(2, "0");
  return `${redHex}${greenHex}${blueHex}`.toUpperCase();
}

function applyOoxmlColorModifiers(baseHex6: string, modBodyXml: string): string {
  let red = Number.parseInt(baseHex6.slice(0, 2), 16);
  let green = Number.parseInt(baseHex6.slice(2, 4), 16);
  let blue = Number.parseInt(baseHex6.slice(4, 6), 16);
  const lumModRaw = modBodyXml.match(/<a:lumMod\b[^>]*\bval="(\d+)"/i)?.[1];
  const lumOffRaw = modBodyXml.match(/<a:lumOff\b[^>]*\bval="(-?\d+)"/i)?.[1];
  if (lumModRaw !== undefined || lumOffRaw !== undefined) {
    const [hue, sat, lum] = rgbToHslTuple(red, green, blue);
    const modFactor = lumModRaw !== undefined ? Number(lumModRaw) / 100000 : 1;
    const offDelta = lumOffRaw !== undefined ? Number(lumOffRaw) / 100000 : 0;
    const nextHex = hslToRgbHex(hue, sat, lum * modFactor + offDelta);
    red = Number.parseInt(nextHex.slice(0, 2), 16);
    green = Number.parseInt(nextHex.slice(2, 4), 16);
    blue = Number.parseInt(nextHex.slice(4, 6), 16);
  }
  const tintRaw = modBodyXml.match(/<a:tint\b[^>]*\bval="(\d+)"/i)?.[1];
  if (tintRaw !== undefined) {
    const ratio = Math.max(0, Math.min(1, Number(tintRaw) / 100000));
    red = clampByte(255 - (255 - red) * ratio);
    green = clampByte(255 - (255 - green) * ratio);
    blue = clampByte(255 - (255 - blue) * ratio);
  }
  const shadeRaw = modBodyXml.match(/<a:shade\b[^>]*\bval="(\d+)"/i)?.[1];
  if (shadeRaw !== undefined) {
    const ratio = Math.max(0, Math.min(1, Number(shadeRaw) / 100000));
    red = clampByte(red * ratio);
    green = clampByte(green * ratio);
    blue = clampByte(blue * ratio);
  }
  const rgbLower = `${red.toString(16).padStart(2, "0")}${green.toString(16).padStart(2, "0")}${blue.toString(16).padStart(2, "0")}`;
  const alphaRaw = modBodyXml.match(/<a:alpha\b[^>]*\bval="(\d+)"/i)?.[1];
  if (!alphaRaw) return `#${rgbLower}`;
  const alphaByte = clampByte((Number(alphaRaw) / 100000) * 255);
  return `#${rgbLower}${alphaByte.toString(16).padStart(2, "0")}`;
}

export function resolveDrawingMlColorHex(
  xmlChunk: string,
  themeCtx?: PptxThemeMasterContext,
  clrMapOverride?: Readonly<Record<string, string>>
): string | undefined {
  if (!xmlChunk || /<a:noFill\b/i.test(xmlChunk)) return undefined;
  const srgbHit = xmlChunk.match(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"(?:\s*\/>|>([\s\S]*?)<\/a:srgbClr>)/i);
  if (srgbHit) return applyOoxmlColorModifiers(srgbHit[1].toUpperCase(), srgbHit[2] ?? "");
  const sysHit = xmlChunk.match(/<a:sysClr\b([^>]*?)(?:\s*\/>|>([\s\S]*?)<\/a:sysClr>)/i);
  if (sysHit) {
    const lastClr = sysHit[1].match(/\blastClr="([0-9A-Fa-f]{6})"/i)?.[1];
    const sysVal = (sysHit[1].match(/\bval="([^"]+)"/i)?.[1] ?? "").toLowerCase();
    const fallbackHex = lastClr ? lastClr.toUpperCase() : sysVal.includes("windowtext") ? "000000" : "FFFFFF";
    return applyOoxmlColorModifiers(fallbackHex, sysHit[2] ?? "");
  }
  const prstHit = xmlChunk.match(/<a:prstClr\b[^>]*\bval="([^"]+)"(?:\s*\/>|>([\s\S]*?)<\/a:prstClr>)/i);
  if (prstHit) {
    const baseHex = PRESET_COLOR_HEX[prstHit[1].toLowerCase()];
    if (baseHex) return applyOoxmlColorModifiers(baseHex, prstHit[2] ?? "");
  }
  const schemeHit = xmlChunk.match(/<a:schemeClr\b[^>]*\bval="([^"]+)"(?:\s*\/>|>([\s\S]*?)<\/a:schemeClr>)/i);
  if (schemeHit) {
    const rawSlot = schemeHit[1];
    const activeMap = clrMapOverride ?? themeCtx?.masterClrMap ?? DEFAULT_CLR_MAP;
    const mappedSlot = activeMap[rawSlot] ?? rawSlot;
    const palette = themeCtx?.schemeColors ?? DEFAULT_SCHEME_COLORS;
    const resolvedBase = palette[mappedSlot] ?? palette[rawSlot] ?? (mappedSlot === "phClr" ? palette.accent1 : undefined);
    if (resolvedBase) return applyOoxmlColorModifiers(resolvedBase, schemeHit[2] ?? "");
  }
  return undefined;
}

function parseThemeXmlColorsAndFonts(themeXml: string): {
  schemeColors: Record<string, string>;
  majorFont?: string;
  minorFont?: string;
} {
  const schemeColors: Record<string, string> = { ...DEFAULT_SCHEME_COLORS };
  const clrSchemeBody = themeXml.match(/<a:clrScheme\b[^>]*>([\s\S]*?)<\/a:clrScheme>/i)?.[1] ?? "";
  for (const slotName of Object.keys(DEFAULT_SCHEME_COLORS)) {
    const slotInner = clrSchemeBody.match(new RegExp(`<a:${slotName}\\b[^>]*>([\\s\\S]*?)<\\/a:${slotName}>`, "i"))?.[1];
    if (!slotInner) continue;
    const srgb = slotInner.match(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i)?.[1];
    const sysLast = slotInner.match(/<a:sysClr\b[^>]*\blastClr="([0-9A-Fa-f]{6})"/i)?.[1];
    const chosen = srgb ?? sysLast;
    if (chosen) schemeColors[slotName] = chosen.toUpperCase();
  }
  const majorSec = themeXml.match(/<a:majorFont\b[^>]*>([\s\S]*?)<\/a:majorFont>/i)?.[1] ?? "";
  const minorSec = themeXml.match(/<a:minorFont\b[^>]*>([\s\S]*?)<\/a:minorFont>/i)?.[1] ?? "";
  const pickFont = (sec: string): string | undefined => {
    const eaFace = sec.match(/<a:ea\b[^>]*\btypeface="([^"]+)"/i)?.[1]?.trim();
    const latinFace = sec.match(/<a:latin\b[^>]*\btypeface="([^"]+)"/i)?.[1]?.trim();
    return eaFace || latinFace || undefined;
  };
  return { schemeColors, majorFont: pickFont(majorSec), minorFont: pickFont(minorSec) };
}

function parseClrMapAttributes(xmlText: string, tagPattern: string): Record<string, string> | null {
  const tagAttrs = xmlText.match(new RegExp(`<${tagPattern}\\b([^>]*)\\/?>`, "i"))?.[1];
  if (!tagAttrs) return null;
  const out: Record<string, string> = { ...DEFAULT_CLR_MAP };
  let foundAny = false;
  for (const keyName of Object.keys(DEFAULT_CLR_MAP)) {
    const attrVal = tagAttrs.match(new RegExp(`\\b${keyName}="([^"]+)"`, "i"))?.[1];
    if (attrVal) {
      out[keyName] = attrVal;
      foundAny = true;
    }
  }
  return foundAny ? out : null;
}

function extractBgColorFromSlideOrMasterXml(
  xmlText: string,
  themeCtx: PptxThemeMasterContext,
  clrMap: Readonly<Record<string, string>>
): string | undefined {
  const bgBody = xmlText.match(/<p:bg\b[^>]*>([\s\S]*?)<\/p:bg>/i)?.[1];
  if (!bgBody) return undefined;
  return resolveDrawingMlColorHex(bgBody, themeCtx, clrMap);
}

export function readXmlIntAttr(attrsText: string, attrName: string): number | undefined {
  const hit = attrsText.match(new RegExp(`\\b${attrName}="(-?\\d+)"`, "i"));
  if (!hit) return undefined;
  const parsed = Number.parseInt(hit[1], 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function parseXmlTagOffXY(xmlChunk: string, tagName = "a:off"): { x: number; y: number } | null {
  const tagAttrs = xmlChunk.match(new RegExp(`<${tagName}\\b([^>]*)\\/?>`, "i"))?.[1];
  if (!tagAttrs) return null;
  const xVal = readXmlIntAttr(tagAttrs, "x");
  const yVal = readXmlIntAttr(tagAttrs, "y");
  return xVal !== undefined && yVal !== undefined ? { x: xVal, y: yVal } : null;
}

export function parseXmlTagExtCxCy(xmlChunk: string, tagName = "a:ext"): { cx: number; cy: number } | null {
  const tagAttrs = xmlChunk.match(new RegExp(`<${tagName}\\b([^>]*)\\/?>`, "i"))?.[1];
  if (!tagAttrs) return null;
  const cxVal = readXmlIntAttr(tagAttrs, "cx");
  const cyVal = readXmlIntAttr(tagAttrs, "cy");
  return cxVal !== undefined && cyVal !== undefined ? { cx: cxVal, cy: cyVal } : null;
}

function normalizePhKey(phAttrs: string): { exactKey: string; typeKey: string; rawType: string; phIdx: string } {
  const rawType = (phAttrs.match(/\btype="([^"]+)"/i)?.[1] ?? "").toLowerCase();
  const phType = rawType || "body";
  const phIdx = phAttrs.match(/\bidx="(\d+)"/i)?.[1] ?? "";
  return { exactKey: phIdx ? `${phType}:${phIdx}` : phType, typeKey: phType, rawType, phIdx };
}

function extractPlaceholdersMapFromContainerXml(
  xmlText: string,
  themeCtx: PptxThemeMasterContext,
  clrMap: Readonly<Record<string, string>>,
  baseMap?: ReadonlyMap<string, PptxPlaceholderInheritEntry>
): Map<string, PptxPlaceholderInheritEntry> {
  const result = new Map<string, PptxPlaceholderInheritEntry>();
  if (baseMap) {
    for (const [kStr, vItem] of baseMap.entries()) result.set(kStr, { ...vItem });
  }
  for (const spMatch of xmlText.matchAll(/<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/gi)) {
    const spInner = spMatch[1];
    const phAttrs = spInner.match(/<p:ph\b([^>]*)\/?>/i)?.[1];
    if (phAttrs === undefined) continue;
    const { exactKey, typeKey } = normalizePhKey(phAttrs);
    const prev = result.get(exactKey) ?? result.get(typeKey);
    const spPr = spInner.match(/<p:spPr\b[^>]*>([\s\S]*?)<\/p:spPr>/i)?.[1] ?? "";
    const offM = parseXmlTagOffXY(spPr, "a:off");
    const extM = parseXmlTagExtCxCy(spPr, "a:ext");
    const szRaw = spInner.match(/\bsz="(\d+)"/i)?.[1];
    const defRPrBody = spInner.match(/<a:(?:defRPr|rPr)\b[^>]*>([\s\S]*?)<\/a:(?:defRPr|rPr)>/i)?.[1] ?? "";
    const merged: PptxPlaceholderInheritEntry = {
      key: exactKey,
      leftEmu: offM ? offM.x : prev?.leftEmu,
      topEmu: offM ? offM.y : prev?.topEmu,
      cxEmu: extM ? extM.cx : prev?.cxEmu,
      cyEmu: extM ? extM.cy : prev?.cyEmu,
      fontSizePt: szRaw ? Math.round(Number(szRaw) / 100) : prev?.fontSizePt,
      textColorHex: resolveDrawingMlColorHex(defRPrBody, themeCtx, clrMap) ?? prev?.textColorHex
    };
    result.set(exactKey, merged);
    if (!result.has(typeKey)) result.set(typeKey, merged);
  }
  return result;
}

function resolveRelativePartPath(basePart: string, relTarget: string): string {
  const trimmed = relTarget.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("/")) return trimmed.replace(/^\/+/, "");
  if (trimmed.startsWith("ppt/")) return trimmed;
  const segs = basePart.split("/");
  segs.pop();
  for (const part of trimmed.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") segs.pop();
    else segs.push(part);
  }
  return segs.join("/");
}

function findThemeBytesForPart(
  partPath: string,
  archiveMap: ReadonlyMap<string, Uint8Array>,
  decoder: TextDecoder
): Uint8Array | undefined {
  const segs = partPath.replace(/^\/+/, "").split("/");
  const fileName = segs.pop() ?? "";
  const dirPrefix = segs.length > 0 ? `${segs.join("/")}/` : "";
  const relsBytes = archiveMap.get(`${dirPrefix}_rels/${fileName}.rels`);
  if (!relsBytes) return undefined;
  const relsXml = decoder.decode(relsBytes);
  for (const relHit of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/gi)) {
    const relType = relHit[1].match(/\bType="([^"]+)"/i)?.[1] ?? "";
    const target = relHit[1].match(/\bTarget="([^"]+)"/i)?.[1] ?? "";
    if (relType.toLowerCase().endsWith("/theme") || target.includes("theme/")) {
      const resolved = resolveRelativePartPath(partPath, target);
      if (resolved && archiveMap.has(resolved)) {
        return archiveMap.get(resolved);
      }
    }
  }
  return undefined;
}

function findPrimaryMasterAndThemeBytes(
  archiveMap: ReadonlyMap<string, Uint8Array>,
  decoder: TextDecoder
): { masterKey?: string; masterBytes?: Uint8Array; themeBytes?: Uint8Array } {
  const masterKey = archiveMap.has("ppt/slideMasters/slideMaster1.xml")
    ? "ppt/slideMasters/slideMaster1.xml"
    : Array.from(archiveMap.keys()).find((candKey) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/i.test(candKey));
  const masterBytes = masterKey ? archiveMap.get(masterKey) : undefined;
  const themeBytes = masterKey ? findThemeBytesForPart(masterKey, archiveMap, decoder) : undefined;
  return { masterKey, masterBytes, themeBytes: themeBytes ?? archiveMap.get("ppt/theme/theme1.xml") };
}

export function buildPptxThemeMasterContext(
  archiveMap: ReadonlyMap<string, Uint8Array>,
  presXml: string,
  decoder: TextDecoder
): PptxThemeMasterContext {
  const szMatch = parseXmlTagExtCxCy(presXml, "p:sldSz");
  const sldCxEmu = szMatch ? Math.max(914400, szMatch.cx) : 9144000;
  const sldCyEmu = szMatch ? Math.max(914400, szMatch.cy) : 5143500;
  const ratio = sldCyEmu / sldCxEmu;
  const aspectRatio: "16:9" | "4:3" = ratio > 0.68 ? "4:3" : "16:9";
  const stageWidthPx = aspectRatio === "4:3" ? 720 : 960;
  const stageHeightPx = 540;
  const { masterKey, masterBytes, themeBytes } = findPrimaryMasterAndThemeBytes(archiveMap, decoder);
  const parsedTheme = themeBytes
    ? parseThemeXmlColorsAndFonts(decoder.decode(themeBytes))
    : { schemeColors: { ...DEFAULT_SCHEME_COLORS } };
  const ctx: PptxThemeMasterContext = {
    sldCxEmu,
    sldCyEmu,
    stageWidthPx,
    stageHeightPx,
    emuPerPxX: sldCxEmu / stageWidthPx,
    emuPerPxY: sldCyEmu / stageHeightPx,
    aspectRatio,
    schemeColors: parsedTheme.schemeColors,
    majorFont: parsedTheme.majorFont,
    minorFont: parsedTheme.minorFont,
    masterClrMap: { ...DEFAULT_CLR_MAP },
    masterPlaceholders: new Map(),
    primaryMasterPath: masterKey,
    activeMasterPath: masterKey
  };
  if (masterBytes) hydrateMasterDefaultsIntoContext(decoder.decode(masterBytes), ctx);
  return ctx;
}

export function buildScopedSlideMasterThemeContext(
  baseCtx: PptxThemeMasterContext,
  masterPath: string | undefined,
  masterXml: string | undefined,
  layoutPath: string | undefined,
  archiveMap: ReadonlyMap<string, Uint8Array>,
  decoder: TextDecoder
): PptxThemeMasterContext {
  if (!masterPath && !layoutPath) return baseCtx;
  const themeBytes =
    (masterPath ? findThemeBytesForPart(masterPath, archiveMap, decoder) : undefined) ??
    (layoutPath ? findThemeBytesForPart(layoutPath, archiveMap, decoder) : undefined);
  if (!themeBytes && (!masterPath || masterPath === baseCtx.primaryMasterPath)) {
    return baseCtx;
  }
  const parsedTheme = themeBytes
    ? parseThemeXmlColorsAndFonts(decoder.decode(themeBytes))
    : {
        schemeColors: { ...baseCtx.schemeColors },
        majorFont: baseCtx.majorFont,
        minorFont: baseCtx.minorFont
      };
  const scopedCtx: PptxThemeMasterContext = {
    sldCxEmu: baseCtx.sldCxEmu,
    sldCyEmu: baseCtx.sldCyEmu,
    stageWidthPx: baseCtx.stageWidthPx,
    stageHeightPx: baseCtx.stageHeightPx,
    emuPerPxX: baseCtx.emuPerPxX,
    emuPerPxY: baseCtx.emuPerPxY,
    aspectRatio: baseCtx.aspectRatio,
    schemeColors: parsedTheme.schemeColors,
    majorFont: parsedTheme.majorFont,
    minorFont: parsedTheme.minorFont,
    masterClrMap: { ...DEFAULT_CLR_MAP },
    masterPlaceholders: new Map(),
    primaryMasterPath: baseCtx.primaryMasterPath,
    activeMasterPath: masterPath ?? baseCtx.primaryMasterPath
  };
  if (masterXml) hydrateMasterDefaultsIntoContext(masterXml, scopedCtx);
  return scopedCtx;
}

function hydrateMasterDefaultsIntoContext(masterXml: string, ctx: PptxThemeMasterContext): void {
  const parsedMap = parseClrMapAttributes(masterXml, "p:clrMap");
  if (parsedMap) ctx.masterClrMap = parsedMap;
  ctx.masterBgHex = extractBgColorFromSlideOrMasterXml(masterXml, ctx, ctx.masterClrMap);
  const txStyles = masterXml.match(/<p:txStyles\b[^>]*>([\s\S]*?)<\/p:txStyles>/i)?.[1] ?? "";
  const titleStyle = txStyles.match(/<p:titleStyle\b[^>]*>([\s\S]*?)<\/p:titleStyle>/i)?.[1] ?? "";
  const bodyStyle = txStyles.match(/<p:bodyStyle\b[^>]*>([\s\S]*?)<\/p:bodyStyle>/i)?.[1] ?? "";
  const titleSz = titleStyle.match(/\bsz="(\d+)"/i)?.[1];
  const bodySz = bodyStyle.match(/\bsz="(\d+)"/i)?.[1];
  if (titleSz) ctx.masterTitlePt = Math.round(Number(titleSz) / 100);
  if (bodySz) ctx.masterBodyPt = Math.round(Number(bodySz) / 100);
  ctx.masterTextColor =
    resolveDrawingMlColorHex(bodyStyle, ctx, ctx.masterClrMap) ??
    resolveDrawingMlColorHex(titleStyle, ctx, ctx.masterClrMap);
  ctx.masterPlaceholders = extractPlaceholdersMapFromContainerXml(masterXml, ctx, ctx.masterClrMap);
}

export function resolveSlideMasterConfigFromThemeContext(
  ctx: PptxThemeMasterContext,
  extMaster?: WppSlideMasterConfig | null
): WppSlideMasterConfig {
  const sizeMeta = {
    sldCxEmu: ctx.sldCxEmu,
    sldCyEmu: ctx.sldCyEmu,
    emuPerPxX: ctx.emuPerPxX,
    emuPerPxY: ctx.emuPerPxY
  };
  if (extMaster) {
    return {
      ...sizeMeta,
      ...extMaster,
      aspectRatio: extMaster.aspectRatio ?? ctx.aspectRatio
    };
  }
  const txSlot = ctx.masterClrMap.tx1 ?? "dk1";
  const txHex = ctx.masterTextColor ?? `#${(ctx.schemeColors[txSlot] ?? "000000").toLowerCase()}`;
  return {
    aspectRatio: ctx.aspectRatio,
    ...sizeMeta,
    themeBgColor: ctx.masterBgHex,
    fontFamily: ctx.minorFont ?? ctx.majorFont,
    bodyFontSizePt: ctx.masterBodyPt,
    textColor: txHex
  };
}

export function resolveSlideInheritanceChain(
  slideXml: string,
  layoutXml: string | undefined,
  masterXml: string | undefined,
  themeCtx: PptxThemeMasterContext
): PptxSlideInheritanceChain {
  let clrMap = { ...themeCtx.masterClrMap };
  let masterPhs = themeCtx.masterPlaceholders;
  let masterBg = themeCtx.masterBgHex;
  if (masterXml) {
    const mMap = parseClrMapAttributes(masterXml, "p:clrMap");
    if (mMap) clrMap = mMap;
    masterBg = extractBgColorFromSlideOrMasterXml(masterXml, themeCtx, clrMap) ?? masterBg;
    masterPhs = extractPlaceholdersMapFromContainerXml(masterXml, themeCtx, clrMap);
  }
  let layoutBg: string | undefined;
  let placeholders = masterPhs;
  if (layoutXml) {
    const lOvr = parseClrMapAttributes(layoutXml, "a:overrideClrMapping");
    if (lOvr) clrMap = lOvr;
    layoutBg = extractBgColorFromSlideOrMasterXml(layoutXml, themeCtx, clrMap);
    placeholders = extractPlaceholdersMapFromContainerXml(layoutXml, themeCtx, clrMap, masterPhs);
  }
  const slideOvr = parseClrMapAttributes(slideXml, "a:overrideClrMapping");
  if (slideOvr) clrMap = slideOvr;
  const slideBg = extractBgColorFromSlideOrMasterXml(slideXml, themeCtx, clrMap);
  const inheritedBgHex = slideBg ?? layoutBg ?? masterBg;
  const isSecondaryMaster = Boolean(
    themeCtx.activeMasterPath && themeCtx.primaryMasterPath && themeCtx.activeMasterPath !== themeCtx.primaryMasterPath
  );
  const fallbackBg1 = resolveDrawingMlColorHex('<a:solidFill><a:schemeClr val="bg1"/></a:solidFill>', themeCtx, clrMap);
  const effectiveSlideBgHex = isSecondaryMaster ? (inheritedBgHex ?? fallbackBg1) : (slideBg ?? layoutBg);
  return {
    clrMap,
    explicitSlideOrLayoutBgHex: slideBg ?? layoutBg,
    inheritedBgHex,
    effectiveSlideBgHex,
    placeholders
  };
}

export function resolvePlaceholderFromChain(
  spInnerXml: string,
  chain?: PptxSlideInheritanceChain
): PptxPlaceholderInheritEntry | undefined {
  if (!chain) return undefined;
  const phAttrs = spInnerXml.match(/<p:ph\b([^>]*)\/?>/i)?.[1];
  if (phAttrs === undefined) return undefined;
  const { exactKey, typeKey, rawType, phIdx } = normalizePhKey(phAttrs);
  const direct = chain.placeholders.get(exactKey) ?? chain.placeholders.get(typeKey);
  if (direct) return direct;
  if (!rawType && phIdx) {
    return (
      chain.placeholders.get(`obj:${phIdx}`) ??
      chain.placeholders.get(`body:${phIdx}`) ??
      chain.placeholders.get(`subtitle:${phIdx}`) ??
      chain.placeholders.get("obj") ??
      chain.placeholders.get("body")
    );
  }
  return undefined;
}

export function resolveMajorOrMinorThemeFont(
  typefaceAttr: string | undefined,
  themeCtx?: PptxThemeMasterContext
): string | undefined {
  if (!typefaceAttr) return undefined;
  const trimmed = typefaceAttr.trim();
  if (trimmed.startsWith("+mj-")) return themeCtx?.majorFont;
  if (trimmed.startsWith("+mn-")) return themeCtx?.minorFont;
  return trimmed || undefined;
}

function clampCropAxisPair(firstPct: number, secondPct: number): [number, number] {
  const c1 = Math.max(-100, Math.min(97, Math.round(firstPct * 100) / 100));
  const c2 = Math.max(-100, Math.min(97, Math.round(secondPct * 100) / 100));
  if (c1 + c2 < 98) return [c1, c2];
  if (c1 > 0 && c2 > 0) {
    const scale = 97.5 / (c1 + c2);
    return [Math.round(c1 * scale * 100) / 100, Math.round(c2 * scale * 100) / 100];
  }
  return c1 >= c2 ? [Math.round((97.5 - c2) * 100) / 100, c2] : [c1, Math.round((97.5 - c1) * 100) / 100];
}

export function parsePptxSrcRectCropPct(picXml: string): WppStageLayer["cropInsetsPct"] | undefined {
  const srcRectAttrs = picXml.match(/<a:srcRect\b([^>]*)\/?>/i)?.[1];
  if (!srcRectAttrs) return undefined;
  const readPct = (attrName: string): number => {
    const rawVal = readXmlIntAttr(srcRectAttrs, attrName);
    return rawVal !== undefined ? rawVal / 1000 : 0;
  };
  const [left, right] = clampCropAxisPair(readPct("l"), readPct("r"));
  const [top, bottom] = clampCropAxisPair(readPct("t"), readPct("b"));
  if (left === 0 && top === 0 && right === 0 && bottom === 0) return undefined;
  return { left, top, right, bottom };
}

export function buildPptxSrcRectXml(crop?: WppStageLayer["cropInsetsPct"]): string {
  if (!crop) return "";
  const [left, right] = clampCropAxisPair(crop.left || 0, crop.right || 0);
  const [top, bottom] = clampCropAxisPair(crop.top || 0, crop.bottom || 0);
  const lVal = Math.round(left * 1000);
  const tVal = Math.round(top * 1000);
  const rVal = Math.round(right * 1000);
  const bVal = Math.round(bottom * 1000);
  if (lVal === 0 && tVal === 0 && rVal === 0 && bVal === 0) return "";
  return `<a:srcRect l="${lVal}" t="${tVal}" r="${rVal}" b="${bVal}"/>`;
}

export function wrapGroupedLayerXmlNodes(
  groupId: string,
  groupSeq: number,
  memberLayers: readonly WppStageLayer[],
  memberXmlNodes: readonly string[],
  emuPerPxX: number,
  emuPerPxY = emuPerPxX,
  explicitGroupShapeId?: number
): string {
  const minLeftPx = Math.min(...memberLayers.map((ly) => ly.leftPx));
  const minTopPx = Math.min(...memberLayers.map((ly) => ly.topPx));
  const maxRightPx = Math.max(...memberLayers.map((ly) => ly.leftPx + ly.widthPx));
  const maxBottomPx = Math.max(...memberLayers.map((ly) => ly.topPx + ly.heightPx));
  const gx = Math.round(minLeftPx * emuPerPxX);
  const gy = Math.round(minTopPx * emuPerPxY);
  const gcx = Math.max(Math.round(emuPerPxX), Math.round((maxRightPx - minLeftPx) * emuPerPxX));
  const gcy = Math.max(Math.round(emuPerPxY), Math.round((maxBottomPx - minTopPx) * emuPerPxY));
  const safeName = groupId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const resolvedId = explicitGroupShapeId ?? (500 + groupSeq);
  const grpSpPr = `<p:grpSpPr><a:xfrm><a:off x="${gx}" y="${gy}"/><a:ext cx="${gcx}" cy="${gcy}"/><a:chOff x="${gx}" y="${gy}"/><a:chExt cx="${gcx}" cy="${gcy}"/></a:xfrm></p:grpSpPr>`;
  return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${resolvedId}" name="Group_${safeName}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>${grpSpPr}${memberXmlNodes.join("")}</p:grpSp>`;
}
