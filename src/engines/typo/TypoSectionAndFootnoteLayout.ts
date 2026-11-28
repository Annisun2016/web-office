import {
  computeWrapPolygonHorizontalSpanPct,
  parseWrapPolygon,
  type WrapPoint
} from "../WriterWrapPolygonEngine";
import type {
  TypoFloatingZone,
  TypoFlowBlock,
  TypoFootnoteEntry,
  TypoRunProps
} from "./TypoModel";

export interface SectionMarginsOverrideTw {
  readonly topTw?: number;
  readonly bottomTw?: number;
  readonly leftTw?: number;
  readonly rightTw?: number;
  readonly headerTw?: number;
  readonly footerTw?: number;
  readonly gutterTw?: number;
}

export interface SectionBreakExtraMeta {
  readonly pageNumberFormat?: string;
  readonly hasExplicitPageStart?: boolean;
  readonly sectionMarginsTw?: SectionMarginsOverrideTw;
}

export interface FloatingZoneWrapMeta {
  readonly wrapMode?: "square" | "tight" | "through" | "topBottom" | "behind" | "inFront";
  readonly offsetXTw?: number;
  readonly wrapPolygon?: readonly WrapPoint[];
  readonly consumedHeightTw?: number;
}

export interface SubRowSliceSpec {
  readonly offsetTw: number;
  readonly clipHeightTw: number;
  readonly fullRowHeightTw: number;
}

export const FOOTNOTE_SEP_HEIGHT_TW = 200;
export const FOOTNOTE_LINE_STEP_TW = 260;

const SECTION_BREAK_META = new WeakMap<TypoFlowBlock, SectionBreakExtraMeta>();
const SECTION_PAGES_RUN_PROPS = new WeakSet<TypoRunProps>();
const FLOATING_ZONE_META = new WeakMap<TypoFloatingZone, FloatingZoneWrapMeta>();

function parseOptIntAttr(el: HTMLElement, attrName: string): number | undefined {
  const raw = el.getAttribute(attrName);
  if (raw === null || raw === "") return undefined;
  const num = Number.parseInt(raw, 10);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

export function extractSectionBreakMetaFromElement(el: HTMLElement): SectionBreakExtraMeta {
  const pageNumberFormat = el.getAttribute("data-wo-page-number-format") ?? undefined;
  const hasExplicitPageStart = el.getAttribute("data-wo-page-number-start") !== null;
  const topTw = parseOptIntAttr(el, "data-wo-section-margin-top-tw");
  const bottomTw = parseOptIntAttr(el, "data-wo-section-margin-bottom-tw");
  const leftTw = parseOptIntAttr(el, "data-wo-section-margin-left-tw");
  const rightTw = parseOptIntAttr(el, "data-wo-section-margin-right-tw");
  const headerTw = parseOptIntAttr(el, "data-wo-section-header-tw");
  const footerTw = parseOptIntAttr(el, "data-wo-section-footer-tw");
  const gutterTw = parseOptIntAttr(el, "data-wo-section-gutter-tw");
  const hasAnyMargin =
    topTw !== undefined || bottomTw !== undefined || leftTw !== undefined ||
    rightTw !== undefined || headerTw !== undefined || footerTw !== undefined || gutterTw !== undefined;
  return {
    ...(pageNumberFormat ? { pageNumberFormat } : {}),
    ...(hasExplicitPageStart ? { hasExplicitPageStart: true } : {}),
    ...(hasAnyMargin ? { sectionMarginsTw: { topTw, bottomTw, leftTw, rightTw, headerTw, footerTw, gutterTw } } : {})
  };
}

export function registerSectionBreakMeta(block: TypoFlowBlock, meta: SectionBreakExtraMeta): void {
  SECTION_BREAK_META.set(block, meta);
}

export function getSectionBreakMeta(block: TypoFlowBlock): SectionBreakExtraMeta | undefined {
  const hit = SECTION_BREAK_META.get(block);
  if (hit) return hit;
  if (block.kind === "pageBreak" && block.source) {
    const parsed = extractSectionBreakMetaFromElement(block.source);
    SECTION_BREAK_META.set(block, parsed);
    return parsed;
  }
  return undefined;
}

export function markRunPropsAsSectionPages(props: TypoRunProps): void {
  SECTION_PAGES_RUN_PROPS.add(props);
}

export function isRunPropsSectionPages(props: TypoRunProps | undefined): boolean {
  return Boolean(props && SECTION_PAGES_RUN_PROPS.has(props));
}

export function registerFloatingZoneMeta(zone: TypoFloatingZone, meta: FloatingZoneWrapMeta): void {
  FLOATING_ZONE_META.set(zone, meta);
}

export function getFloatingZoneMeta(zone: TypoFloatingZone): FloatingZoneWrapMeta | undefined {
  const hit = FLOATING_ZONE_META.get(zone);
  if (hit) return hit;
  const rawPoly = zone.source?.dataset.woWrapPolygon;
  if (rawPoly) {
    const fallbackMeta: FloatingZoneWrapMeta = { wrapPolygon: parseWrapPolygon(rawPoly) };
    FLOATING_ZONE_META.set(zone, fallbackMeta);
    return fallbackMeta;
  }
  return undefined;
}

export function isTopBottomFloatingZone(zone: TypoFloatingZone): boolean {
  if (zone.layerMode !== undefined) return false;
  const meta = getFloatingZoneMeta(zone);
  if (meta?.wrapMode) return meta.wrapMode === "topBottom";
  return zone.side === "both";
}

export function computeSingleZoneObstructionAtBand(
  zone: TypoFloatingZone,
  colWidthTw: number,
  bandTopTw: number,
  bandBottomTw: number
): { leftTw: number; rightTw: number } {
  if (zone.layerMode !== undefined || isTopBottomFloatingZone(zone)) {
    return { leftTw: 0, rightTw: 0 };
  }
  const meta = getFloatingZoneMeta(zone);
  const consumedTw = meta?.consumedHeightTw ?? 0;
  const localTopTw = bandTopTw + consumedTw;
  const localBotTw = bandBottomTw + consumedTw;
  const totalSpanTw = zone.heightTw + zone.gapTw;
  if (localBotTw <= 0 || localTopTw >= totalSpanTw) return { leftTw: 0, rightTw: 0 };

  let minXPct = 0;
  let maxXPct = 100;
  if (meta?.wrapPolygon && zone.heightTw > 0) {
    const topPct = (Math.max(0, localTopTw) / zone.heightTw) * 100;
    const botPct = (Math.min(zone.heightTw, Math.max(localTopTw + 20, localBotTw)) / zone.heightTw) * 100;
    const span = computeWrapPolygonHorizontalSpanPct(meta.wrapPolygon, topPct, botPct);
    if (!span) return { leftTw: 0, rightTw: 0 };
    minXPct = span.minXPct;
    maxXPct = span.maxXPct;
  }
  const polyLeftTw = Math.round((minXPct / 100) * zone.widthTw);
  const polyRightTw = Math.round((maxXPct / 100) * zone.widthTw);

  if (zone.side === "both") {
    const effOffsetXTw = meta?.offsetXTw ?? Math.max(0, Math.round((colWidthTw - zone.widthTw) / 2));
    const leftGapSpace = effOffsetXTw + polyLeftTw - zone.gapTw;
    const rightGapSpace = colWidthTw - (effOffsetXTw + polyRightTw + zone.gapTw);
    if (rightGapSpace >= leftGapSpace) {
      return { leftTw: Math.max(0, effOffsetXTw + polyRightTw + zone.gapTw), rightTw: 0 };
    }
    return { leftTw: 0, rightTw: Math.max(0, colWidthTw - (effOffsetXTw + polyLeftTw) + zone.gapTw) };
  }
  if (zone.side === "left") {
    const leadOffset = meta?.offsetXTw ?? 0;
    return { leftTw: Math.max(0, leadOffset + polyRightTw + zone.gapTw), rightTw: 0 };
  }
  if (zone.side === "right") {
    const rightSpan = zone.widthTw - polyLeftTw;
    return { leftTw: 0, rightTw: Math.max(0, rightSpan + zone.gapTw) };
  }
  return { leftTw: 0, rightTw: 0 };
}

function estimateFootnoteGlyphWidthTw(ch: string): number {
  const code = ch.codePointAt(0) ?? 0x20;
  if (ch === " " || ch === "\t") return 56;
  if (code <= 0x7f) {
    if (ch >= "A" && ch <= "Z") return 115;
    if ((ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9")) return 96;
    return 64;
  }
  if (code >= 0x2000 && code <= 0x206f) return 90;
  return 180;
}

const FOOTNOTE_KINSOKU_LINE_START_FORBIDDEN = new Set([
  "，", "。", "、", "；", "：", "！", "？", "）", "》", "】", "”", "’", ",", ".", ";", ":", "!", "?", ")"
]);

export function wrapFootnoteEntryLines(entry: TypoFootnoteEntry, bodyWidthTw: number): string[] {
  const safeWidthTw = Math.max(1440, bodyWidthTw);
  const fullText = entry.marker ? `${entry.marker} ${entry.text}` : entry.text;
  const rawParas = fullText.replace(/\r\n/g, "\n").split("\n");
  const lines: string[] = [];
  for (const paraStr of rawParas) {
    if (!paraStr) {
      lines.push("");
      continue;
    }
    let curLine = "";
    let curWidth = 0;
    for (const ch of Array.from(paraStr)) {
      const chW = estimateFootnoteGlyphWidthTw(ch);
      if (curLine && curWidth + chW > safeWidthTw && !FOOTNOTE_KINSOKU_LINE_START_FORBIDDEN.has(ch)) {
        lines.push(curLine);
        curLine = ch;
        curWidth = chW;
      } else {
        curLine += ch;
        curWidth += chW;
      }
    }
    if (curLine || lines.length === 0) lines.push(curLine);
  }
  return lines.length > 0 ? lines : [fullText];
}

export function measureExactFootnotesReserveTw(
  notes: readonly TypoFootnoteEntry[],
  bodyWidthTw = 8306
): number {
  if (notes.length === 0) return 0;
  let totalLines = 0;
  for (const entry of notes) {
    totalLines += wrapFootnoteEntryLines(entry, bodyWidthTw).length;
  }
  return FOOTNOTE_SEP_HEIGHT_TW + totalLines * FOOTNOTE_LINE_STEP_TW;
}

export function splitOversizedPageFootnotes(
  notes: readonly TypoFootnoteEntry[],
  maxZoneHeightTw: number,
  bodyWidthTw: number
): { kept: TypoFootnoteEntry[]; overflow: TypoFootnoteEntry[] } {
  const maxLines = Math.max(1, Math.floor((maxZoneHeightTw - FOOTNOTE_SEP_HEIGHT_TW) / FOOTNOTE_LINE_STEP_TW));
  const kept: TypoFootnoteEntry[] = [];
  const overflow: TypoFootnoteEntry[] = [];
  let remLines = maxLines;
  for (const note of notes) {
    if (remLines <= 0) {
      overflow.push(note);
      continue;
    }
    const lines = wrapFootnoteEntryLines(note, bodyWidthTw);
    if (lines.length <= remLines) {
      kept.push(note);
      remLines -= lines.length;
      continue;
    }
    const keptJoined = lines.slice(0, remLines).join("");
    const prefixLen = note.marker ? note.marker.length + 1 : 0;
    const keptText = note.marker && keptJoined.startsWith(`${note.marker} `)
      ? keptJoined.slice(prefixLen)
      : keptJoined;
    const remText = lines.slice(remLines).join("");
    kept.push({ id: note.id, marker: note.marker, text: keptText });
    if (remText.trim().length > 0) {
      overflow.push({ id: `${note.id}-cont`, marker: "", text: remText });
    }
    remLines = 0;
  }
  return { kept, overflow };
}

function collectDirectTrList(tableEl: HTMLElement): HTMLTableRowElement[] {
  const rows: HTMLTableRowElement[] = [];
  for (const child of Array.from(tableEl.children)) {
    if (child.tagName === "TR") rows.push(child as HTMLTableRowElement);
    else if (child.tagName === "THEAD" || child.tagName === "TBODY" || child.tagName === "TFOOT") {
      for (const sub of Array.from(child.children)) {
        if (sub.tagName === "TR") rows.push(sub as HTMLTableRowElement);
      }
    }
  }
  return rows;
}

function lookupFootnoteTextInHostStore(sourceEl: HTMLElement, fnId: string): string {
  const hostRoot = sourceEl.parentElement;
  if (!hostRoot) return "";
  const storeItems = hostRoot.querySelectorAll<HTMLElement>("[data-wo-footnote-id]");
  for (const item of Array.from(storeItems)) {
    if (item.dataset.woFootnoteId === fnId) {
      return (item.textContent ?? "").trim();
    }
  }
  return "";
}

export function extractFootnotesFromOpaqueSlice(
  sourceEl: HTMLElement | undefined,
  startRow?: number,
  endRow?: number
): TypoFootnoteEntry[] {
  if (!sourceEl) return [];
  const entries: TypoFootnoteEntry[] = [];
  const seen = new Set<string>();
  const pushFromSup = (supEl: HTMLElement): void => {
    const fnId = supEl.dataset.woFootnoteRef;
    if (!fnId || seen.has(fnId)) return;
    seen.add(fnId);
    const noteText = supEl.dataset.woFootnoteText || lookupFootnoteTextInHostStore(sourceEl, fnId);
    entries.push({
      id: fnId,
      marker: supEl.dataset.woFootnoteMarker || supEl.textContent || `[${fnId}]`,
      text: noteText
    });
  };
  if (sourceEl.tagName === "TABLE" && startRow !== undefined && endRow !== undefined) {
    const rows = collectDirectTrList(sourceEl);
    for (let i = startRow; i < endRow && i < rows.length; i += 1) {
      rows[i]!.querySelectorAll<HTMLElement>("[data-wo-footnote-ref]").forEach(pushFromSup);
    }
    return entries;
  }
  sourceEl.querySelectorAll<HTMLElement>("[data-wo-footnote-ref]").forEach(pushFromSup);
  return entries;
}
