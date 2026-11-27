import type {
  TypoFloatingZone,
  TypoFlowBlock,
  TypoFootnoteEntry,
  TypoLineLayout,
  TypoParagraph,
  TypoParagraphLayout,
  TypoTableRowMetrics,
  TypoTableSlice
} from "./TypoModel";
import { getBodyHeightTw, getBodyWidthTw, NORMAL_DOTM_SECTION } from "./TypoNormalDotmBaseline";
import { envForColumn, getColumnCount, getColumnWidthTw, type TypoColumnLayout } from "./TypoColumns";
import { layoutTypoParagraph, layoutTypoParagraphCached, type TypoLayoutEnvironment } from "./TypoParagraphLayouter";
import {
  extractFootnotesFromOpaqueSlice,
  FOOTNOTE_LINE_STEP_TW,
  FOOTNOTE_SEP_HEIGHT_TW,
  getFloatingZoneMeta,
  getSectionBreakMeta,
  isTopBottomFloatingZone,
  measureExactFootnotesReserveTw,
  registerFloatingZoneMeta,
  splitOversizedPageFootnotes,
  wrapFootnoteEntryLines,
  type SectionMarginsOverrideTw,
  type SubRowSliceSpec
} from "./TypoSectionAndFootnoteLayout";
import { computeNestedTablePageSplitRows, type NestedTablePageSlice } from "../LegacyOfficeLongtailCodec";
import { TYPO_EPSILON_TW } from "./TypoUnits";
import { isVerticalSectionDirection } from "./TypoVerticalRenderer";
import { formatNoteSequenceMarker } from "../FieldNumberFormat";

/**
 * 物理分页：以行为单位把段落装入各页版心：
 * - 段落可在任意两行之间跨页拆分；
 * - widowControl=true 时执行孤行控制 (页首/页尾至少保留 2 行)。Normal 样式为 widowControl=0，默认不启用；
 * - 不透明块 (表格/图片) 不拆分：当前页放不下且当前页已有内容时整体移到下一页；
 * - 分页符强制换页；
 * - 分栏时先填满当前栏再换到下一栏，最后一栏放满才换页；分栏符强制换栏。
 * 假设 (未经实测校准)：自然分页后位于页首的段落不计段前间距；分页符之后的段落保留段前间距。
 */

export type TypoPageItem =
  | {
      kind: "line";
      /** 所属块在分页输入 blocks 中的下标。 */
      blockIndex: number;
      paragraph: TypoParagraph;
      line: TypoLineLayout;
      /** 段内行号。 */
      lineIndex: number;
      /** 行顶端相对版心顶端。 */
      topTw: number;
      /** 当首行存在 topBottom 浮动对象下推时，浮动对象的原始锚点 Y 偏移。 */
      floatAnchorTopTw?: number;
      isParagraphFirstLine: boolean;
      /** 所在栏 (从 0 起)。 */
      columnIndex: number;
      sectionIndex?: number;
      columnsOverride?: TypoColumnLayout;
    }
  | {
      kind: "opaque";
      blockIndex: number;
      source?: HTMLElement;
      topTw: number;
      heightTw: number;
      columnIndex: number;
      sectionIndex?: number;
      tableSlice?: TypoTableSlice;
      subRowSlice?: SubRowSliceSpec;
      columnsOverride?: TypoColumnLayout;
    };

export interface TypoPage {
  index: number;
  sectionIndex?: number;
  startedNewSection?: boolean;
  items: TypoPageItem[];
  usedHeightTw: number;
  endedByBreakKind?: "page" | "section" | "column";
  orientationOverride?: "portrait" | "landscape";
  pageNumberDisplay?: number;
  hasExplicitSectionStart?: boolean;
  pageNumberFormat?: string;
  sectionTotalPages?: number;
  sectionWidthTw?: number;
  sectionHeightTw?: number;
  sectionMarginsTw?: SectionMarginsOverrideTw;
  footnotes?: TypoFootnoteEntry[];
}

interface CarryFloatState {
  baseZone: TypoFloatingZone;
  consumedHeightTw: number;
}

interface PageCursor {
  pages: TypoPage[];
  page: TypoPage;
  yTw: number;
  startedByBreak: boolean;
  columnIndex: number;
  columnCount: number;
  /** 当前栏已放入的条目数。 */
  columnItemCount: number;
  /** 当前栏自顶部起是否全部为连续未折断的 keepNext 段落。 */
  allKeepNextInColumn: boolean;
  currentSectionIndex: number;
  currentOrientation?: "portrait" | "landscape";
  currentPageNumber: number;
  currentHasExplicitPageStart?: boolean;
  currentPageNumberFormat?: string;
  currentSectionWidthTw?: number;
  currentSectionHeightTw?: number;
  currentSectionMarginsTw?: SectionMarginsOverrideTw;
  sectionOffsetYTw: number;
  sectionStartItemIdx: number;
  activeColumnsOverride?: TypoColumnLayout;
  activeBodyWidthTw: number;
  activeBodyHeightTw: number;
  pendingFootnoteContinuations: TypoFootnoteEntry[];
  activeCarryFloats: CarryFloatState[];
}

const MIN_WIDOW_LINES = 2;

function clampCurrentPageFootnotesOverflow(cursor: PageCursor): void {
  const notes = cursor.page.footnotes;
  if (!notes || notes.length === 0) return;
  if (!notes.some((noteItem) => wrapFootnoteEntryLines(noteItem, cursor.activeBodyWidthTw).length > 1)) return;
  const availFromUsed = Math.max(FOOTNOTE_SEP_HEIGHT_TW + FOOTNOTE_LINE_STEP_TW, cursor.activeBodyHeightTw - cursor.page.usedHeightTw);
  const exactReserveTw = measureExactFootnotesReserveTw(notes, cursor.activeBodyWidthTw);
  if (exactReserveTw <= availFromUsed) return;
  const maxByBody = Math.max(FOOTNOTE_SEP_HEIGHT_TW + FOOTNOTE_LINE_STEP_TW, Math.floor(cursor.activeBodyHeightTw * 0.65));
  const maxZoneTw = Math.min(maxByBody, availFromUsed);
  const split = splitOversizedPageFootnotes(notes, maxZoneTw, cursor.activeBodyWidthTw);
  cursor.page.footnotes = split.kept;
  if (split.overflow.length > 0) {
    cursor.pendingFootnoteContinuations.unshift(...split.overflow);
  }
}

function newPage(cursor: PageCursor, byBreak: boolean): void {
  clampCurrentPageFootnotesOverflow(cursor);
  cursor.currentPageNumber += 1;
  const carryNotes = cursor.pendingFootnoteContinuations.splice(0, cursor.pendingFootnoteContinuations.length);
  cursor.page = {
    index: cursor.pages.length,
    sectionIndex: cursor.currentSectionIndex,
    items: [],
    usedHeightTw: 0,
    pageNumberDisplay: cursor.currentPageNumber,
    ...(cursor.currentHasExplicitPageStart ? { hasExplicitSectionStart: true } : {}),
    ...(cursor.currentPageNumberFormat ? { pageNumberFormat: cursor.currentPageNumberFormat } : {}),
    ...(cursor.currentOrientation ? { orientationOverride: cursor.currentOrientation } : {}),
    ...(cursor.currentSectionWidthTw ? { sectionWidthTw: cursor.currentSectionWidthTw } : {}),
    ...(cursor.currentSectionHeightTw ? { sectionHeightTw: cursor.currentSectionHeightTw } : {}),
    ...(cursor.currentSectionMarginsTw ? { sectionMarginsTw: cursor.currentSectionMarginsTw } : {}),
    ...(carryNotes.length > 0 ? { footnotes: carryNotes } : {})
  };
  cursor.pages.push(cursor.page);
  cursor.yTw = 0;
  cursor.sectionOffsetYTw = 0;
  cursor.sectionStartItemIdx = 0;
  cursor.startedByBreak = byBreak;
  cursor.columnIndex = 0;
  cursor.columnItemCount = 0;
  cursor.allKeepNextInColumn = true;
  cursor.activeCarryFloats = [];
}

/** 当前栏放满（或遇到分栏符）：换到下一栏，最后一栏时换页。 */
function advanceColumn(cursor: PageCursor, byBreak: boolean): void {
  cursor.activeCarryFloats = [];
  if (cursor.columnIndex + 1 >= cursor.columnCount) {
    newPage(cursor, byBreak);
    return;
  }
  cursor.columnIndex += 1;
  cursor.columnItemCount = 0;
  cursor.allKeepNextInColumn = true;
  cursor.yTw = cursor.sectionOffsetYTw;
  cursor.startedByBreak = byBreak;
}

/** 分页符换页；奇数页 / 偶数页分节符在页码奇偶不符时再换一页（中间留空白页）。 */
function breakToNextPage(cursor: PageCursor, parity: "odd" | "even" | undefined, isSection = false): void {
  cursor.page.endedByBreakKind = isSection ? "section" : "page";
  newPage(cursor, true);
  if (!parity) return;
  const isOddPage = (cursor.page.index + 1) % 2 === 1;
  if (isOddPage !== (parity === "odd")) newPage(cursor, true);
}

function createCursor(
  columnCount: number,
  bodyWidthTw: number,
  bodyHeightTw: number,
  initialCols?: TypoColumnLayout
): PageCursor {
  const first: TypoPage = { index: 0, sectionIndex: 0, items: [], usedHeightTw: 0, pageNumberDisplay: 1 };
  return {
    pages: [first],
    page: first,
    yTw: 0,
    startedByBreak: false,
    columnIndex: 0,
    columnCount,
    columnItemCount: 0,
    allKeepNextInColumn: true,
    currentSectionIndex: 0,
    currentPageNumber: 1,
    sectionOffsetYTw: 0,
    sectionStartItemIdx: 0,
    activeColumnsOverride: initialCols,
    activeBodyWidthTw: bodyWidthTw,
    activeBodyHeightTw: bodyHeightTw,
    pendingFootnoteContinuations: [],
    activeCarryFloats: []
  };
}

function isAtNaturalPageTop(cursor: PageCursor): boolean {
  return cursor.yTw === 0 && (cursor.page.index > 0 || cursor.columnIndex > 0) && !cursor.startedByBreak;
}

function recordUsedHeight(cursor: PageCursor): void {
  cursor.page.usedHeightTw = Math.max(cursor.page.usedHeightTw, cursor.yTw);
  cursor.columnItemCount += 1;
}

function collectLineFootnotes(para: TypoParagraph, line: TypoLineLayout): TypoFootnoteEntry[] {
  const entries: TypoFootnoteEntry[] = [];
  const seen = new Set<string>();
  for (const glyph of line.glyphs) {
    const fn = para.runs[glyph.runIndex]?.props.footnoteEntry;
    if (fn && !seen.has(fn.id)) {
      seen.add(fn.id);
      entries.push(fn);
    }
  }
  return entries;
}

export function measureFootnotesReserveTw(
  noteCountOrList: number | readonly TypoFootnoteEntry[],
  bodyWidthTw = 8306,
  maxCapTw?: number
): number {
  if (typeof noteCountOrList === "number") {
    return noteCountOrList <= 0 ? 0 : FOOTNOTE_SEP_HEIGHT_TW + noteCountOrList * FOOTNOTE_LINE_STEP_TW;
  }
  const exactTw = measureExactFootnotesReserveTw(noteCountOrList, bodyWidthTw);
  return maxCapTw !== undefined ? Math.min(exactTw, maxCapTw) : exactTw;
}

function resolveFirstLineFloatDropTw(layout: TypoParagraphLayout): number {
  if (layout.lines.length === 0) return 0;
  return Math.max(0, layout.lines[0].topTw - layout.spacingBeforeTw);
}

/** 从 startLine 起，当前页剩余空间（扣除当页已引用的页底脚注保留高度与首行浮动偏移）能放下的行数。 */
function countFittingLines(
  lines: TypoLineLayout[],
  startLine: number,
  availableTw: number,
  para?: TypoParagraph,
  existingNotes?: readonly TypoFootnoteEntry[],
  firstLineDropTw = 0,
  bodyWidthTw = 8306,
  maxNoteCapTw?: number
): number {
  let used = 0;
  let count = 0;
  const collectedNotes: TypoFootnoteEntry[] = existingNotes ? [...existingNotes] : [];
  const initialReserveTw = measureFootnotesReserveTw(collectedNotes, bodyWidthTw, maxNoteCapTw);
  const noteIds = new Set<string>(collectedNotes.map((item) => item.id));
  for (let i = startLine; i < lines.length; i += 1) {
    if (para) {
      for (const fn of collectLineFootnotes(para, lines[i])) {
        if (!noteIds.has(fn.id)) {
          noteIds.add(fn.id);
          collectedNotes.push(fn);
        }
      }
    }
    const reserveTw = measureFootnotesReserveTw(collectedNotes, bodyWidthTw, maxNoteCapTw);
    const addedReserveTw = Math.max(0, reserveTw - initialReserveTw);
    used += (i === 0 ? firstLineDropTw : 0) + lines[i].heightTw;
    if (used + addedReserveTw > availableTw + TYPO_EPSILON_TW) break;
    count += 1;
  }
  return count;
}

/** 孤行控制：调整本页放入的行数，返回 0 表示整段移到下一页。 */
function applyWidowControl(fit: number, startLine: number, total: number, pageHasContent: boolean): number {
  const remaining = total - startLine;
  if (fit >= remaining) return fit;
  if (startLine === 0 && fit < MIN_WIDOW_LINES && pageHasContent) return 0;
  const left = remaining - fit;
  if (left < MIN_WIDOW_LINES && fit - (MIN_WIDOW_LINES - left) >= (startLine === 0 ? MIN_WIDOW_LINES : 1)) {
    return fit - (MIN_WIDOW_LINES - left);
  }
  return fit;
}

function placeLines(
  cursor: PageCursor,
  blockIndex: number,
  para: TypoParagraph,
  layout: TypoParagraphLayout,
  from: number,
  count: number,
  emittedLineOffset = 0
): void {
  const firstDropTw = resolveFirstLineFloatDropTw(layout);
  for (let i = from; i < from + count; i += 1) {
    const line = layout.lines[i];
    const globalLineIdx = emittedLineOffset + i;
    const isFirstParaLine = globalLineIdx === 0;
    const anchorTopTw = cursor.yTw;
    if (isFirstParaLine && firstDropTw > 0) cursor.yTw += firstDropTw;
    cursor.page.items.push({
      kind: "line",
      blockIndex,
      paragraph: para,
      line,
      lineIndex: globalLineIdx,
      topTw: cursor.yTw,
      ...(isFirstParaLine && firstDropTw > 0 ? { floatAnchorTopTw: anchorTopTw } : {}),
      isParagraphFirstLine: isFirstParaLine,
      columnIndex: cursor.columnIndex,
      sectionIndex: cursor.currentSectionIndex,
      ...(cursor.activeColumnsOverride ? { columnsOverride: cursor.activeColumnsOverride } : {})
    });
    const lineNotes = collectLineFootnotes(para, line);
    if (lineNotes.length > 0) {
      cursor.page.footnotes ??= [];
      for (const fn of lineNotes) {
        if (!cursor.page.footnotes.some((existing) => existing.id === fn.id)) cursor.page.footnotes.push(fn);
      }
    }
    cursor.yTw += line.heightTw;
    recordUsedHeight(cursor);
  }
  if (!para.props.keepNext || from + count < layout.lines.length) {
    cursor.allKeepNextInColumn = false;
  }
}

function measureKeepNextChainReserveTw(
  blocks: readonly TypoFlowBlock[],
  fromBlockIdx: number,
  env: TypoLayoutEnvironment,
  columnIndex: number
): number {
  let totalReserveTw = 0;
  for (let idx = fromBlockIdx; idx < blocks.length; idx += 1) {
    const blk = blocks[idx];
    if (!blk || blk.kind === "pageBreak") break;
    if (blk.kind === "opaque") {
      const firstPartTw = blk.tableRows ? (blk.tableRows.rowHeightsTw[0] ?? blk.heightTw) : blk.heightTw;
      totalReserveTw += blk.spacingBeforeTw + firstPartTw;
      break;
    }
    const nextLayout = layoutTypoParagraphCached(blk.paragraph, envForColumn(env, columnIndex));
    const nextDropTw = resolveFirstLineFloatDropTw(nextLayout);
    if (blk.paragraph.props.keepNext && idx + 1 < blocks.length) {
      const allLinesTw = nextDropTw + nextLayout.lines.reduce((accSum, ln) => accSum + ln.heightTw, 0);
      totalReserveTw += nextLayout.spacingBeforeTw + allLinesTw + nextLayout.spacingAfterTw;
      continue;
    }
    const minLines = blk.paragraph.props.widowControl && nextLayout.lines.length >= 2 ? 2 : (blk.paragraph.props.keepLines ? nextLayout.lines.length : 1);
    const minUnitTw = nextDropTw + nextLayout.lines.slice(0, minLines).reduce((accSum, ln) => accSum + ln.heightTw, 0);
    totalReserveTw += nextLayout.spacingBeforeTw + minUnitTw;
    break;
  }
  return totalReserveTw;
}

function adjustFitForParagraphRules(
  cursor: PageCursor,
  para: TypoParagraph,
  layout: TypoParagraphLayout,
  lineIndex: number,
  bodyTw: number,
  initialFit: number,
  env: TypoLayoutEnvironment,
  followingBlocks?: readonly TypoFlowBlock[]
): number {
  let fit = initialFit;
  if (para.props.keepLines && lineIndex === 0 && fit < layout.lines.length && cursor.columnItemCount > 0) {
    return 0;
  }
  if (!para.props.keepNext || !followingBlocks || followingBlocks.length === 0 || lineIndex + fit < layout.lines.length) {
    return fit;
  }
  const beforeTw = lineIndex === 0 && !isAtNaturalPageTop(cursor) ? layout.spacingBeforeTw : 0;
  const leadDropTw = lineIndex === 0 ? resolveFirstLineFloatDropTw(layout) : 0;
  const usedByFitTw = leadDropTw + layout.lines.slice(lineIndex, lineIndex + fit).reduce((sumTw, lineItem) => sumTw + lineItem.heightTw, 0);
  const maxNoteCapTw = Math.floor(bodyTw * 0.65);
  const reservedTw = measureFootnotesReserveTw(cursor.page.footnotes ?? [], cursor.activeBodyWidthTw, maxNoteCapTw);
  const maxUsableTw = bodyTw - reservedTw;
  const remainingTw = maxUsableTw - (cursor.yTw + beforeTw + usedByFitTw + layout.spacingAfterTw);
  const nextFirstTw = measureKeepNextChainReserveTw(followingBlocks, 0, env, cursor.columnIndex);
  if (cursor.allKeepNextInColumn || usedByFitTw + layout.spacingAfterTw + nextFirstTw > maxUsableTw + TYPO_EPSILON_TW) {
    return fit;
  }
  if (nextFirstTw > 0 && remainingTw < nextFirstTw - TYPO_EPSILON_TW) {
    if (para.props.keepLines && cursor.columnItemCount > 0) return 0;
    if (fit === 1 && lineIndex === 0 && cursor.columnItemCount > 0) return 0;
    if (fit > 1) {
      let reducedFit = fit - 1;
      let remAfterSplit = layout.lines.length - (lineIndex + reducedFit);
      if (para.props.widowControl && remAfterSplit === 1 && reducedFit - 1 >= 2) {
        reducedFit -= 1;
        remAfterSplit = layout.lines.length - (lineIndex + reducedFit);
      }
      if (para.props.widowControl && (reducedFit < 2 || remAfterSplit < 2)) {
        return cursor.columnItemCount > 0 ? 0 : fit;
      }
      fit = reducedFit;
    }
  }
  return fit;
}

function resolveFitCount(
  cursor: PageCursor,
  para: TypoParagraph,
  layout: TypoParagraphLayout,
  lineIndex: number,
  bodyTw: number,
  env: TypoLayoutEnvironment,
  followingBlocks?: readonly TypoFlowBlock[]
): number {
  const before = lineIndex === 0 && !isAtNaturalPageTop(cursor) ? layout.spacingBeforeTw : 0;
  const maxNoteCapTw = Math.floor(bodyTw * 0.65);
  const reservedTw = measureFootnotesReserveTw(cursor.page.footnotes ?? [], cursor.activeBodyWidthTw, maxNoteCapTw);
  const availableTw = bodyTw - reservedTw - cursor.yTw - before;
  const firstDropTw = lineIndex === 0 ? resolveFirstLineFloatDropTw(layout) : 0;
  let fit = countFittingLines(layout.lines, lineIndex, availableTw, para, cursor.page.footnotes, firstDropTw, cursor.activeBodyWidthTw, maxNoteCapTw);
  if (para.props.widowControl) fit = applyWidowControl(fit, lineIndex, layout.lines.length, cursor.columnItemCount > 0);
  return adjustFitForParagraphRules(cursor, para, layout, lineIndex, bodyTw, fit, env, followingBlocks);
}

function computeConsumedCharCount(para: TypoParagraph, lastPlacedLine: TypoLineLayout | undefined): number {
  if (!lastPlacedLine || lastPlacedLine.glyphs.length === 0) return 0;
  const lastGlyph = lastPlacedLine.glyphs[lastPlacedLine.glyphs.length - 1];
  let prefixSum = 0;
  for (let i = 0; i < lastGlyph.runIndex && i < para.runs.length; i += 1) {
    prefixSum += para.runs[i].text.length;
  }
  return prefixSum + lastGlyph.charOffset + lastGlyph.text.length;
}

function relayoutRemainingParagraphForNewColumn(
  para: TypoParagraph,
  consumedChars: number,
  colEnv: TypoLayoutEnvironment,
  preserveTrailingEmptyLine = false
): TypoParagraphLayout | null {
  const slicedRuns: TypoParagraph["runs"] = [];
  const runIdxMap: number[] = [];
  const baseCharOffsets: number[] = [];
  let skipRem = consumedChars;
  for (let i = 0; i < para.runs.length; i += 1) {
    const curRun = para.runs[i];
    if (skipRem >= curRun.text.length) {
      skipRem -= curRun.text.length;
      continue;
    }
    slicedRuns.push(skipRem > 0 ? { ...curRun, text: curRun.text.slice(skipRem) } : curRun);
    runIdxMap.push(i);
    baseCharOffsets.push(skipRem);
    skipRem = 0;
  }
  if (slicedRuns.length === 0 && !preserveTrailingEmptyLine) return null;
  const remPara: TypoParagraph = {
    ...para,
    runs: slicedRuns,
    listMarker: undefined,
    floatingZones: undefined,
    dropCap: undefined,
    props: { ...para.props, indFirstLineTw: 0, spacingBeforeTw: 0 }
  };
  const remLayout = layoutTypoParagraph(remPara, colEnv);
  for (const ln of remLayout.lines) {
    for (const glyph of ln.glyphs) {
      glyph.charOffset += baseCharOffsets[glyph.runIndex] ?? 0;
      glyph.runIndex = runIdxMap[glyph.runIndex] ?? glyph.runIndex;
    }
  }
  return remLayout;
}

function advanceParagraphToNextColumn(
  cursor: PageCursor,
  para: TypoParagraph,
  env: TypoLayoutEnvironment,
  curColWidthTw: number,
  prevPlacedLine: TypoLineLayout | undefined,
  consumedCharsAcc: number
): { relaidOut: boolean; nextColWidthTw: number; nextLayout: TypoParagraphLayout | null; nextConsumedAcc: number } {
  advanceColumn(cursor, false);
  const nextColWidthTw = getColumnWidthTw(env, cursor.columnIndex);
  if (nextColWidthTw === curColWidthTw) {
    return { relaidOut: false, nextColWidthTw, nextLayout: null, nextConsumedAcc: consumedCharsAcc };
  }
  const consumed = computeConsumedCharCount(para, prevPlacedLine);
  const nextConsumed = Math.max(consumedCharsAcc, consumed);
  const keepEmpty = Boolean(prevPlacedLine?.endsWithLineBreak);
  const remLayout = relayoutRemainingParagraphForNewColumn(para, nextConsumed, envForColumn(env, cursor.columnIndex), keepEmpty);
  return { relaidOut: true, nextColWidthTw, nextLayout: remLayout, nextConsumedAcc: nextConsumed };
}

function buildParagraphWithCarryFloats(cursor: PageCursor, para: TypoParagraph, beforeOffsetTw: number): TypoParagraph {
  if (cursor.activeCarryFloats.length === 0) return para;
  const carryZones: TypoFloatingZone[] = cursor.activeCarryFloats.map((carry) => {
    const cloneZone: TypoFloatingZone = {
      side: carry.baseZone.side,
      widthTw: carry.baseZone.widthTw,
      heightTw: carry.baseZone.heightTw,
      gapTw: carry.baseZone.gapTw,
      ...(carry.baseZone.layerMode ? { layerMode: carry.baseZone.layerMode } : {})
    };
    const baseMeta = getFloatingZoneMeta(carry.baseZone);
    registerFloatingZoneMeta(cloneZone, {
      ...baseMeta,
      consumedHeightTw: carry.consumedHeightTw + beforeOffsetTw
    });
    return cloneZone;
  });
  return {
    ...para,
    floatingZones: [...carryZones, ...(para.floatingZones ?? [])]
  };
}

function updateCarryFloatsAfterParagraph(
  cursor: PageCursor,
  origPara: TypoParagraph,
  sameColAdvanceTw: number,
  ownFloatConsumedTw: number
): void {
  if (cursor.activeCarryFloats.length > 0 && sameColAdvanceTw > 0) {
    cursor.activeCarryFloats = cursor.activeCarryFloats
      .map((carry) => ({ baseZone: carry.baseZone, consumedHeightTw: carry.consumedHeightTw + sameColAdvanceTw }))
      .filter((carry) => carry.consumedHeightTw < carry.baseZone.heightTw + carry.baseZone.gapTw);
  }
  for (const zone of origPara.floatingZones ?? []) {
    if (zone.layerMode !== undefined || isTopBottomFloatingZone(zone)) continue;
    if (ownFloatConsumedTw < zone.heightTw + zone.gapTw) {
      cursor.activeCarryFloats.push({ baseZone: zone, consumedHeightTw: ownFloatConsumedTw });
    }
  }
}

function finalizeCarryFloatsAfterSameCol(
  cursor: PageCursor,
  para: TypoParagraph,
  initialPage: TypoPage,
  initialCol: number,
  startYOnInitialCol: number,
  leadBeforeTw: number,
  emittedBefore: boolean
): void {
  if (cursor.page !== initialPage || cursor.columnIndex !== initialCol) return;
  const totalAdvanceTw = Math.max(0, cursor.yTw - startYOnInitialCol);
  const ownConsumedTw = Math.max(0, totalAdvanceTw - (emittedBefore ? leadBeforeTw : 0));
  updateCarryFloatsAfterParagraph(cursor, para, totalAdvanceTw, ownConsumedTw);
}

function tryRelayoutOnEmptyNextCol(
  cursor: PageCursor,
  para: TypoParagraph,
  env: TypoLayoutEnvironment,
  curColWidthTw: number,
  isParagraphUntouched: boolean
): { nextColWidthTw: number; nextLayout?: ReturnType<typeof layoutTypoParagraphCached> } {
  advanceColumn(cursor, false);
  const nextW = getColumnWidthTw(env, cursor.columnIndex);
  if ((nextW !== curColWidthTw || cursor.activeCarryFloats.length === 0) && isParagraphUntouched) {
    return { nextColWidthTw: nextW, nextLayout: layoutTypoParagraphCached(para, envForColumn(env, cursor.columnIndex)) };
  }
  return { nextColWidthTw: curColWidthTw };
}

function paginateParagraph(
  cursor: PageCursor,
  blockIndex: number,
  para: TypoParagraph,
  env: TypoLayoutEnvironment,
  bodyTw: number,
  followingBlocks?: readonly TypoFlowBlock[]
): void {
  if (para.props.pageBreakBefore && (cursor.page.items.length > 0 || cursor.columnItemCount > 0)) {
    cursor.page.endedByBreakKind = "page";
    newPage(cursor, true);
  }
  const initialPage = cursor.page;
  const initialCol = cursor.columnIndex;
  const startYOnInitialCol = cursor.yTw;
  const leadBeforeTw = isAtNaturalPageTop(cursor) ? 0 : para.props.spacingBeforeTw;
  let curColWidthTw = getColumnWidthTw(env, cursor.columnIndex);
  let layout = layoutTypoParagraphCached(buildParagraphWithCarryFloats(cursor, para, leadBeforeTw), envForColumn(env, cursor.columnIndex));
  let lineIndex = 0;
  let emittedLineOffset = 0;
  let consumedCharsAcc = 0;
  let emittedBefore = false;
  while (lineIndex < layout.lines.length) {
    const fit = resolveFitCount(cursor, para, layout, lineIndex, bodyTw, env, followingBlocks);
    if (fit === 0 && cursor.columnItemCount > 0) {
      const retry = tryRelayoutOnEmptyNextCol(cursor, para, env, curColWidthTw, lineIndex === 0 && emittedLineOffset === 0 && !emittedBefore);
      curColWidthTw = retry.nextColWidthTw;
      if (retry.nextLayout) layout = retry.nextLayout;
      continue;
    }
    if (!emittedBefore && emittedLineOffset === 0 && lineIndex === 0 && !isAtNaturalPageTop(cursor)) cursor.yTw += layout.spacingBeforeTw;
    emittedBefore = true;
    const count = Math.max(1, fit);
    placeLines(cursor, blockIndex, para, layout, lineIndex, count, emittedLineOffset);
    lineIndex += count;
    if (lineIndex >= layout.lines.length) break;
    const step = advanceParagraphToNextColumn(cursor, para, env, curColWidthTw, layout.lines[lineIndex - 1], consumedCharsAcc);
    if (step.relaidOut) {
      if (!step.nextLayout) break;
      emittedLineOffset += lineIndex;
      consumedCharsAcc = step.nextConsumedAcc;
      layout = step.nextLayout;
      lineIndex = 0;
      curColWidthTw = step.nextColWidthTw;
    }
  }
  cursor.yTw += layout.spacingAfterTw;
  finalizeCarryFloatsAfterSameCol(cursor, para, initialPage, initialCol, startYOnInitialCol, leadBeforeTw, emittedBefore);
}

function sumRowHeights(heightsTw: readonly number[], startIdx: number, endIdx: number): number {
  let total = 0;
  for (let i = startIdx; i < endIdx; i += 1) total += heightsTw[i];
  return total;
}

function countFittingTableRowsWithNotes(
  heightsTw: readonly number[],
  fromRow: number,
  availableTw: number,
  sourceEl: HTMLElement | undefined,
  existingNotes: readonly TypoFootnoteEntry[],
  bodyWidthTw: number,
  maxNoteCapTw: number
): number {
  let used = 0;
  let count = 0;
  const collected: TypoFootnoteEntry[] = [...existingNotes];
  const initialReserveTw = measureFootnotesReserveTw(collected, bodyWidthTw, maxNoteCapTw);
  const seenIds = new Set<string>(collected.map((item) => item.id));
  for (let i = fromRow; i < heightsTw.length; i += 1) {
    if (sourceEl) {
      for (const fn of extractFootnotesFromOpaqueSlice(sourceEl, i, i + 1)) {
        if (!seenIds.has(fn.id)) {
          seenIds.add(fn.id);
          collected.push(fn);
        }
      }
    }
    const addedNoteTw = Math.max(0, measureFootnotesReserveTw(collected, bodyWidthTw, maxNoteCapTw) - initialReserveTw);
    used += heightsTw[i];
    if (used + addedNoteTw > availableTw + TYPO_EPSILON_TW) break;
    count += 1;
  }
  return count;
}

interface TableSlicePlan {
  sliceHeightTw: number;
  fitRows: number;
  repeatCount: number;
  subRowSlice?: SubRowSliceSpec;
}

function buildOversizedRowSlicePlan(
  fullRowTw: number,
  subRowOffsetTw: number,
  overheadTw: number,
  availForRowsTw: number,
  repeatCount: number,
  pageHasContent: boolean
): TableSlicePlan {
  if (pageHasContent && availForRowsTw < 480) return { sliceHeightTw: 0, fitRows: 0, repeatCount };
  const remTw = Math.max(240, fullRowTw - subRowOffsetTw);
  const clipTw = Math.max(240, Math.min(remTw, availForRowsTw));
  return {
    sliceHeightTw: overheadTw + clipTw,
    fitRows: clipTw >= remTw - TYPO_EPSILON_TW ? 1 : 0,
    repeatCount,
    subRowSlice: { offsetTw: subRowOffsetTw, clipHeightTw: clipTw, fullRowHeightTw: fullRowTw }
  };
}

function resolveSlicePlan(
  metrics: TypoTableRowMetrics,
  rowCursor: number,
  subRowOffsetTw: number,
  availableTw: number,
  bodyTw: number,
  bodyWidthTw: number,
  sourceEl: HTMLElement | undefined,
  existingNotes: readonly TypoFootnoteEntry[],
  pageHasContent = false
): TableSlicePlan {
  const isFirstChunk = rowCursor === 0 && subRowOffsetTw === 0;
  const rawRepeat = !isFirstChunk && metrics.headerRowCount > 0 ? metrics.headerRowCount : 0;
  const rawHeaderTw = sumRowHeights(metrics.rowHeightsTw, 0, rawRepeat);
  const suppressRepeat = rawRepeat > 0 && (rawHeaderTw > bodyTw * 0.6 || (!pageHasContent && availableTw - rawHeaderTw < 240));
  const repeatCount = suppressRepeat ? 0 : rawRepeat;
  const overheadTw = repeatCount > 0 ? rawHeaderTw : 0;
  const availForRowsTw = availableTw - overheadTw;
  if (subRowOffsetTw > 0) {
    return buildOversizedRowSlicePlan(metrics.rowHeightsTw[rowCursor] ?? 240, subRowOffsetTw, overheadTw, availForRowsTw, repeatCount, pageHasContent);
  }
  const maxNoteCapTw = Math.floor(bodyTw * 0.65);
  const minRows = isFirstChunk && metrics.headerRowCount > 0 ? Math.min(metrics.rowHeightsTw.length, metrics.headerRowCount + 1) : 1;
  let fitRows = countFittingTableRowsWithNotes(metrics.rowHeightsTw, rowCursor, availForRowsTw, sourceEl, existingNotes, bodyWidthTw, maxNoteCapTw);
  if (sourceEl?.querySelector("table") && rowCursor === 0 && fitRows > 1) {
    const nestedSlices = computeNestedTablePageSplitRows(metrics.rowHeightsTw, availForRowsTw, metrics.headerRowCount > 0);
    const firstSliceRows = nestedSlices[0]?.rowIndices.length ?? 0;
    if (firstSliceRows >= minRows && firstSliceRows < fitRows) fitRows = firstSliceRows;
  }
  if (fitRows < minRows) {
    const firstRowH = metrics.rowHeightsTw[rowCursor] ?? 240;
    if (!metrics.cantSplitRows?.[rowCursor] && firstRowH > bodyTw - overheadTw + TYPO_EPSILON_TW) {
      return buildOversizedRowSlicePlan(firstRowH, 0, overheadTw, availForRowsTw, repeatCount, pageHasContent);
    }
    if (pageHasContent) return { sliceHeightTw: 0, fitRows: 0, repeatCount };
    fitRows = Math.min(metrics.rowHeightsTw.length - rowCursor, minRows);
  }
  const rawRowsTw = sumRowHeights(metrics.rowHeightsTw, rowCursor, rowCursor + fitRows);
  const clampedRowsTw = !pageHasContent ? Math.min(rawRowsTw, Math.max(240, availForRowsTw)) : rawRowsTw;
  return { sliceHeightTw: overheadTw + clampedRowsTw, fitRows, repeatCount };
}

export function planNestedTableContinuationSlices(
  rowHeightsTw: readonly number[],
  bodyTw: number,
  hasHeaderRow: boolean
): NestedTablePageSlice[] {
  return computeNestedTablePageSplitRows(rowHeightsTw, bodyTw, hasHeaderRow);
}

function appendOpaqueFootnotesToPage(
  cursor: PageCursor,
  sourceEl: HTMLElement | undefined,
  startRow?: number,
  endRow?: number
): void {
  const sliceNotes = extractFootnotesFromOpaqueSlice(sourceEl, startRow, endRow);
  if (sliceNotes.length === 0) return;
  cursor.page.footnotes ??= [];
  for (const fn of sliceNotes) {
    if (!cursor.page.footnotes.some((existing) => existing.id === fn.id)) {
      cursor.page.footnotes.push(fn);
    }
  }
}

function emitTableSlicePageItem(
  cursor: PageCursor,
  blockIndex: number,
  sourceEl: HTMLElement | undefined,
  rowCursor: number,
  subRowOffsetTw: number,
  beforeTw: number,
  plan: TableSlicePlan
): void {
  const visibleEndRow = rowCursor + Math.max(1, plan.fitRows);
  cursor.yTw += beforeTw;
  cursor.page.items.push({
    kind: "opaque",
    blockIndex,
    source: sourceEl,
    topTw: cursor.yTw,
    heightTw: plan.sliceHeightTw,
    columnIndex: cursor.columnIndex,
    sectionIndex: cursor.currentSectionIndex,
    tableSlice: { startRow: rowCursor, endRow: visibleEndRow, repeatHeaderCount: plan.repeatCount },
    ...(plan.subRowSlice ? { subRowSlice: plan.subRowSlice } : {}),
    columnsOverride: cursor.activeColumnsOverride
  });
  if (subRowOffsetTw === 0) {
    appendOpaqueFootnotesToPage(cursor, sourceEl, rowCursor, visibleEndRow);
  }
  cursor.yTw += plan.sliceHeightTw;
  recordUsedHeight(cursor);
  cursor.allKeepNextInColumn = false;
  cursor.activeCarryFloats = [];
}

function paginateTableSlices(
  cursor: PageCursor,
  blockIndex: number,
  block: Extract<TypoFlowBlock, { kind: "opaque" }>,
  metrics: TypoTableRowMetrics,
  bodyTw: number
): void {
  let rowCursor = 0;
  let subRowOffsetTw = 0;
  const maxNoteCapTw = Math.floor(bodyTw * 0.65);
  while (rowCursor < metrics.rowHeightsTw.length) {
    const beforeTw = rowCursor === 0 && subRowOffsetTw === 0 && !isAtNaturalPageTop(cursor) ? block.spacingBeforeTw : 0;
    const reservedTw = measureFootnotesReserveTw(cursor.page.footnotes ?? [], cursor.activeBodyWidthTw, maxNoteCapTw);
    const availableTw = bodyTw - reservedTw - cursor.yTw - beforeTw;
    const plan = resolveSlicePlan(
      metrics, rowCursor, subRowOffsetTw, availableTw, bodyTw,
      cursor.activeBodyWidthTw, block.source, cursor.page.footnotes ?? [], cursor.columnItemCount > 0
    );
    if (plan.fitRows === 0 && !plan.subRowSlice && cursor.columnItemCount > 0) {
      advanceColumn(cursor, false);
      continue;
    }
    emitTableSlicePageItem(cursor, blockIndex, block.source, rowCursor, subRowOffsetTw, beforeTw, plan);
    if (plan.subRowSlice && plan.fitRows === 0) {
      subRowOffsetTw += plan.subRowSlice.clipHeightTw;
      advanceColumn(cursor, false);
      continue;
    }
    subRowOffsetTw = 0;
    rowCursor += Math.max(1, plan.fitRows);
    if (rowCursor < metrics.rowHeightsTw.length) advanceColumn(cursor, false);
  }
  cursor.yTw += block.spacingAfterTw;
}

function paginateOpaque(cursor: PageCursor, blockIndex: number, block: Extract<TypoFlowBlock, { kind: "opaque" }>, bodyTw: number): void {
  const before = isAtNaturalPageTop(cursor) ? 0 : block.spacingBeforeTw;
  const maxNoteCapTw = Math.floor(bodyTw * 0.65);
  const opaqueNotes = extractFootnotesFromOpaqueSlice(block.source);
  const mergedNotes = [...(cursor.page.footnotes ?? [])];
  for (const fn of opaqueNotes) {
    if (!mergedNotes.some((existing) => existing.id === fn.id)) mergedNotes.push(fn);
  }
  const reservedTw = measureFootnotesReserveTw(mergedNotes, cursor.activeBodyWidthTw, maxNoteCapTw);
  const fitsWhole = cursor.yTw + before + block.heightTw + reservedTw <= bodyTw + TYPO_EPSILON_TW;
  if (!block.cantSplit && !fitsWhole && block.tableRows && block.tableRows.rowHeightsTw.length >= 1) {
    paginateTableSlices(cursor, blockIndex, block, block.tableRows, bodyTw);
    return;
  }
  if (cursor.columnItemCount > 0 && !fitsWhole) {
    advanceColumn(cursor, false);
  }
  cursor.yTw += isAtNaturalPageTop(cursor) ? 0 : block.spacingBeforeTw;
  const availOnPageTw = Math.max(240, bodyTw - measureFootnotesReserveTw(cursor.page.footnotes ?? [], cursor.activeBodyWidthTw, maxNoteCapTw) - cursor.yTw);
  const clampedHeightTw = cursor.columnItemCount === 0 && block.heightTw > availOnPageTw ? availOnPageTw : block.heightTw;
  cursor.page.items.push({
    kind: "opaque",
    blockIndex,
    source: block.source,
    topTw: cursor.yTw,
    heightTw: clampedHeightTw,
    columnIndex: cursor.columnIndex,
    sectionIndex: cursor.currentSectionIndex,
    columnsOverride: cursor.activeColumnsOverride
  });
  appendOpaqueFootnotesToPage(cursor, block.source);
  cursor.yTw += clampedHeightTw;
  recordUsedHeight(cursor);
  cursor.allKeepNextInColumn = false;
  cursor.activeCarryFloats = [];
  cursor.yTw += block.spacingAfterTw;
}

function rebuildEnvWithNextSection(env: TypoLayoutEnvironment, nextSection: TypoLayoutEnvironment["section"]): TypoLayoutEnvironment {
  const nextBodySpanTw = Math.max(
    480,
    isVerticalSectionDirection(nextSection.writingDirection) ? getBodyHeightTw(nextSection) : getBodyWidthTw(nextSection)
  );
  if (env.columns && env.columns.widthsTw.length > 1) {
    const colCount = env.columns.widthsTw.length;
    const totalSpace = env.columns.spacingsTw.reduce((accSum, spaceVal) => accSum + spaceVal, 0);
    const singleW = Math.max(240, Math.floor((nextBodySpanTw - totalSpace) / colCount));
    const nextCols: TypoColumnLayout = { ...env.columns, widthsTw: Array.from({ length: colCount }, () => singleW) };
    return { ...env, section: nextSection, columnWidthTw: singleW, columns: nextCols };
  }
  return { ...env, section: nextSection, columnWidthTw: nextBodySpanTw };
}

/** 根据节纸张方向、尺寸与节独立页边距重写排版环境，并保留分栏比例。 */
export function resolveEnvForOrientation(
  env: TypoLayoutEnvironment,
  orientation?: "portrait" | "landscape",
  widthOverrideTw?: number,
  heightOverrideTw?: number,
  marginsOverrideTw?: SectionMarginsOverrideTw
): TypoLayoutEnvironment {
  const sec = env.section;
  let nextW = widthOverrideTw ?? sec.pageWidthTw;
  let nextH = heightOverrideTw ?? sec.pageHeightTw;
  let mTop = marginsOverrideTw?.topTw ?? sec.marginTopTw;
  let mBottom = marginsOverrideTw?.bottomTw ?? sec.marginBottomTw;
  let mLeft = marginsOverrideTw?.leftTw ?? sec.marginLeftTw;
  let mRight = marginsOverrideTw?.rightTw ?? sec.marginRightTw;
  const headerTw = marginsOverrideTw?.headerTw ?? sec.headerTw;
  const footerTw = marginsOverrideTw?.footerTw ?? sec.footerTw;
  const gutterTw = marginsOverrideTw?.gutterTw ?? sec.gutterTw;
  if (orientation && (nextW > nextH ? "landscape" : "portrait") !== orientation) {
    [nextW, nextH] = [nextH, nextW];
    if (!marginsOverrideTw) [mTop, mBottom, mLeft, mRight] = [mLeft, mRight, mTop, mBottom];
  }
  if (
    nextW === sec.pageWidthTw && nextH === sec.pageHeightTw &&
    mTop === sec.marginTopTw && mBottom === sec.marginBottomTw &&
    mLeft === sec.marginLeftTw && mRight === sec.marginRightTw &&
    headerTw === sec.headerTw && footerTw === sec.footerTw && gutterTw === sec.gutterTw
  ) {
    return env;
  }
  return rebuildEnvWithNextSection(env, {
    ...sec, pageWidthTw: nextW, pageHeightTw: nextH,
    marginTopTw: mTop, marginBottomTw: mBottom, marginLeftTw: mLeft, marginRightTw: mRight,
    headerTw, footerTw, gutterTw
  });
}

function resolveBodyExtentTw(env: TypoLayoutEnvironment): number {
  return isVerticalSectionDirection(env.section.writingDirection)
    ? getBodyWidthTw(env.section)
    : getBodyHeightTw(env.section);
}

function getItemHeightTw(item: TypoPageItem): number {
  if (item.kind !== "line") return item.heightTw;
  const floatSpanTw = item.floatAnchorTopTw !== undefined ? Math.max(0, item.topTw - item.floatAnchorTopTw) : 0;
  return floatSpanTw + item.line.heightTw;
}

function computeItemBalanceSpacing(
  items: readonly TypoPageItem[],
  idx: number,
  isFirstInColumn: boolean,
  preserveLeadingTop: boolean
): { beforeTw: number; bodyTw: number; afterTw: number } {
  const item = items[idx]!;
  const bodyTw = getItemHeightTw(item);
  if (item.kind !== "line") {
    return { beforeTw: 0, bodyTw, afterTw: 0 };
  }
  const shouldKeepBefore = item.isParagraphFirstLine && (!isFirstInColumn || (idx === 0 && preserveLeadingTop));
  const beforeTw = shouldKeepBefore ? item.paragraph.props.spacingBeforeTw : 0;
  const afterTw = item.line.isLastLine ? item.paragraph.props.spacingAfterTw : 0;
  return { beforeTw, bodyTw, afterTw };
}

function canBreakBalancedColumnBefore(items: readonly TypoPageItem[], breakIdx: number): boolean {
  if (breakIdx <= 0 || breakIdx >= items.length) return false;
  const prev = items[breakIdx - 1]!;
  const cur = items[breakIdx]!;
  if (prev.blockIndex === cur.blockIndex && prev.kind === "line" && cur.kind === "line") {
    if (cur.paragraph.props.keepLines) return false;
    if (cur.paragraph.props.widowControl) {
      let beforeLines = 0;
      let afterLines = 0;
      for (let i = breakIdx - 1; i >= 0 && items[i]!.blockIndex === cur.blockIndex; i -= 1) beforeLines += 1;
      for (let i = breakIdx; i < items.length && items[i]!.blockIndex === cur.blockIndex; i += 1) afterLines += 1;
      if (beforeLines + afterLines >= 2 && (beforeLines < 2 || afterLines < 2)) return false;
    }
    return true;
  }
  if (prev.kind === "line" && prev.line.isLastLine && prev.paragraph.props.keepNext) {
    return false;
  }
  return true;
}

function measureColumnSliceHeightTw(
  items: readonly TypoPageItem[],
  startIdx: number,
  endIdx: number,
  preserveFirstLeading: boolean
): number {
  let heightTw = 0;
  for (let i = startIdx; i < endIdx; i += 1) {
    const sp = computeItemBalanceSpacing(items, i, i === startIdx, preserveFirstLeading && startIdx === 0);
    heightTw += sp.beforeTw + sp.bodyTw + sp.afterTw;
  }
  return heightTw;
}

function chooseColumnBreakIndices(
  items: readonly TypoPageItem[],
  columnCount: number,
  preserveFirstLeading: boolean
): number[] {
  const totalCount = items.length;
  const breaks: number[] = [];
  let segStart = 0;
  for (let col = 0; col < columnCount - 1; col += 1) {
    const remCols = columnCount - col;
    const remHeight = measureColumnSliceHeightTw(items, segStart, totalCount, preserveFirstLeading);
    if (remHeight <= 0) break;
    const idealTarget = remHeight / remCols;
    let bestBreak = -1;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (let cand = segStart + 1; cand < totalCount; cand += 1) {
      if (!canBreakBalancedColumnBefore(items, cand)) continue;
      const candHeight = measureColumnSliceHeightTw(items, segStart, cand, preserveFirstLeading);
      const diff = Math.abs(candHeight - idealTarget) + (candHeight < idealTarget ? idealTarget * 0.08 : 0);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestBreak = cand;
      }
      if (candHeight > idealTarget * 1.6 && bestBreak >= 0) break;
    }
    if (bestBreak < 0) break;
    breaks.push(bestBreak);
    segStart = bestBreak;
  }
  return breaks;
}

export function balancePageColumns(page: TypoPage, columnCount: number, startItemIdx = 0, baseOffsetYTw = 0): void {
  if (columnCount <= 1 || page.items.length <= startItemIdx) return;
  const items = page.items.slice(startItemIdx);
  const firstItem = items[0]!;
  const preserveLeadingTop =
    firstItem.kind === "line" &&
    firstItem.isParagraphFirstLine &&
    firstItem.paragraph.props.spacingBeforeTw > 0 &&
    firstItem.topTw >= baseOffsetYTw + firstItem.paragraph.props.spacingBeforeTw;
  const totalHeightTw = measureColumnSliceHeightTw(items, 0, items.length, preserveLeadingTop);
  if (totalHeightTw <= 0) return;

  const breakSet = new Set<number>(chooseColumnBreakIndices(items, columnCount, preserveLeadingTop));
  let currentColIndex = 0;
  let currentYTw = 0;
  let maxColHeightTw = 0;
  let isFirstInCol = true;

  for (let i = 0; i < items.length; i += 1) {
    if (breakSet.has(i) && currentColIndex < columnCount - 1) {
      maxColHeightTw = Math.max(maxColHeightTw, currentYTw);
      currentColIndex += 1;
      currentYTw = 0;
      isFirstInCol = true;
    }
    const item = items[i]!;
    const sp = computeItemBalanceSpacing(items, i, isFirstInCol, preserveLeadingTop);
    currentYTw += sp.beforeTw;
    item.columnIndex = currentColIndex;
    const anchorYTw = baseOffsetYTw + currentYTw;
    if (item.kind === "line" && item.floatAnchorTopTw !== undefined) {
      const floatSpanTw = Math.max(0, item.topTw - item.floatAnchorTopTw);
      item.floatAnchorTopTw = anchorYTw;
      item.topTw = anchorYTw + floatSpanTw;
    } else {
      item.topTw = anchorYTw;
    }
    currentYTw += sp.bodyTw + sp.afterTw;
    isFirstInCol = false;
  }
  maxColHeightTw = Math.max(maxColHeightTw, currentYTw);
  page.usedHeightTw = baseOffsetYTw + maxColHeightTw;
}

function buildEqualColumnsLayout(
  bodyWidthTw: number,
  colsCount: number,
  colSpaceTw: number,
  hasLineBetween = false
): TypoColumnLayout | undefined {
  if (colsCount <= 1) return { widthsTw: [bodyWidthTw], spacingsTw: [], hasLineBetween: false };
  const totalGap = colSpaceTw * (colsCount - 1);
  const singleW = Math.max(360, Math.floor((bodyWidthTw - totalGap) / colsCount));
  return {
    widthsTw: Array.from({ length: colsCount }, () => singleW),
    spacingsTw: Array.from({ length: colsCount - 1 }, () => colSpaceTw),
    hasLineBetween
  };
}

function hasUniformColumnWidths(cols?: TypoColumnLayout): boolean {
  if (!cols || cols.widthsTw.length <= 1) return true;
  return cols.widthsTw.every((widthVal) => widthVal === cols.widthsTw[0]);
}

function applyContinuousSectionTransition(
  cursor: PageCursor,
  activeEnv: TypoLayoutEnvironment,
  colsCount?: number,
  colSpaceTw = NORMAL_DOTM_SECTION.colSpaceTw,
  hasColSep?: boolean
): TypoLayoutEnvironment {
  if (cursor.columnCount > 1 && hasUniformColumnWidths(activeEnv.columns) && cursor.page.items.length > cursor.sectionStartItemIdx) {
    balancePageColumns(cursor.page, cursor.columnCount, cursor.sectionStartItemIdx, cursor.sectionOffsetYTw);
  }
  cursor.sectionOffsetYTw = cursor.page.usedHeightTw;
  cursor.sectionStartItemIdx = cursor.page.items.length;
  cursor.yTw = cursor.sectionOffsetYTw;
  cursor.columnIndex = 0;
  cursor.columnItemCount = 0;
  cursor.startedByBreak = true;
  if (colsCount !== undefined) {
    const resolvedSep = hasColSep ?? Boolean(activeEnv.columns?.hasLineBetween);
    const nextCols = buildEqualColumnsLayout(getBodyWidthTw(activeEnv.section), colsCount, colSpaceTw, resolvedSep);
    const nextEnv: TypoLayoutEnvironment = {
      ...activeEnv,
      columns: colsCount > 1 ? nextCols : undefined,
      columnWidthTw: nextCols ? nextCols.widthsTw[0] : getBodyWidthTw(activeEnv.section)
    };
    cursor.columnCount = getColumnCount(nextEnv);
    cursor.activeColumnsOverride = nextCols;
    return nextEnv;
  }
  return activeEnv;
}

function applySectionGeometryFromBreak(
  cursor: PageCursor,
  block: Extract<TypoFlowBlock, { kind: "pageBreak" }>,
  baseEnv: TypoLayoutEnvironment,
  activeEnv: TypoLayoutEnvironment
): TypoLayoutEnvironment {
  const extraMeta = getSectionBreakMeta(block);
  if (block.pageNumberStart !== undefined) {
    cursor.currentPageNumber = block.pageNumberStart - 1;
    cursor.currentHasExplicitPageStart = true;
  }
  if (extraMeta?.pageNumberFormat) {
    cursor.currentPageNumberFormat = extraMeta.pageNumberFormat;
  }
  if (extraMeta?.sectionMarginsTw) {
    cursor.currentSectionMarginsTw = { ...cursor.currentSectionMarginsTw, ...extraMeta.sectionMarginsTw };
  }
  if (block.sectionWidthTw && block.sectionHeightTw) {
    cursor.currentSectionWidthTw = block.sectionWidthTw;
    cursor.currentSectionHeightTw = block.sectionHeightTw;
  }
  if (block.sectionOrientation) cursor.currentOrientation = block.sectionOrientation;
  if (block.sectionOrientation || (block.sectionWidthTw && block.sectionHeightTw) || cursor.currentSectionMarginsTw) {
    return resolveEnvForOrientation(
      baseEnv,
      cursor.currentOrientation,
      cursor.currentSectionWidthTw,
      cursor.currentSectionHeightTw,
      cursor.currentSectionMarginsTw
    );
  }
  return activeEnv;
}

function handleContinuousSectionBreakBlock(
  cursor: PageCursor,
  block: Extract<TypoFlowBlock, { kind: "pageBreak" }>,
  baseEnv: TypoLayoutEnvironment,
  activeEnv: TypoLayoutEnvironment
): { nextEnv: TypoLayoutEnvironment; nextBodyTw: number } {
  const extraMeta = getSectionBreakMeta(block);
  cursor.currentSectionIndex += 1;
  const geomEnv = applySectionGeometryFromBreak(cursor, block, baseEnv, activeEnv);
  if (extraMeta?.pageNumberFormat) cursor.currentPageNumberFormat = extraMeta.pageNumberFormat;
  if (block.pageNumberStart !== undefined) {
    cursor.currentPageNumber = block.pageNumberStart;
    cursor.currentHasExplicitPageStart = true;
  }
  const effectiveCols = block.sectionColsCount ?? 1;
  const nextEnv = applyContinuousSectionTransition(
    cursor, geomEnv, effectiveCols,
    block.sectionColSpaceTw ?? NORMAL_DOTM_SECTION.colSpaceTw, block.sectionHasColSep
  );
  cursor.activeBodyWidthTw = getBodyWidthTw(nextEnv.section);
  cursor.activeBodyHeightTw = resolveBodyExtentTw(nextEnv);
  return { nextEnv, nextBodyTw: cursor.activeBodyHeightTw };
}

function handlePageBreakFlowBlock(
  cursor: PageCursor,
  block: Extract<TypoFlowBlock, { kind: "pageBreak" }>,
  baseEnv: TypoLayoutEnvironment,
  activeEnv: TypoLayoutEnvironment
): { nextEnv: TypoLayoutEnvironment; nextBodyTw: number } {
  if (block.isContinuousSection) return handleContinuousSectionBreakBlock(cursor, block, baseEnv, activeEnv);
  if (block.isColumnBreak) {
    cursor.page.endedByBreakKind = "column";
    advanceColumn(cursor, true);
    return { nextEnv: activeEnv, nextBodyTw: resolveBodyExtentTw(activeEnv) };
  }
  const extraMeta = getSectionBreakMeta(block);
  let nextEnv = applySectionGeometryFromBreak(cursor, block, baseEnv, activeEnv);
  cursor.activeBodyWidthTw = getBodyWidthTw(nextEnv.section);
  cursor.activeBodyHeightTw = resolveBodyExtentTw(nextEnv);
  const secAttr = block.source?.getAttribute("data-wo-section-break");
  const isSection =
    block.parity !== undefined || Boolean(secAttr && secAttr !== "0") ||
    block.pageNumberStart !== undefined || Boolean(extraMeta?.pageNumberFormat || extraMeta?.sectionMarginsTw);
  if (isSection) cursor.currentSectionIndex += 1;
  breakToNextPage(cursor, block.parity, isSection);
  if (isSection) cursor.page.startedNewSection = true;
  if (isSection || block.sectionColsCount !== undefined) {
    nextEnv = applyContinuousSectionTransition(
      cursor, nextEnv, block.sectionColsCount ?? 1,
      block.sectionColSpaceTw ?? NORMAL_DOTM_SECTION.colSpaceTw, block.sectionHasColSep
    );
  }
  return { nextEnv, nextBodyTw: cursor.activeBodyHeightTw };
}

function populateSectionTotalPages(pages: TypoPage[]): void {
  const countsBySec = new Map<number, number>();
  for (const page of pages) {
    const secIdx = page.sectionIndex ?? 0;
    countsBySec.set(secIdx, (countsBySec.get(secIdx) ?? 0) + 1);
  }
  for (const page of pages) {
    page.sectionTotalPages = countsBySec.get(page.sectionIndex ?? 0) ?? pages.length;
  }
}

export function paginateTypoFlow(blocks: TypoFlowBlock[], env: TypoLayoutEnvironment): TypoPage[] {
  let activeEnv = env;
  let bodyTw = resolveBodyExtentTw(activeEnv);
  const cursor = createCursor(getColumnCount(activeEnv), getBodyWidthTw(activeEnv.section), bodyTw, activeEnv.columns);
  blocks.forEach((block, blockIndex) => {
    if (block.kind === "pageBreak") {
      const updated = handlePageBreakFlowBlock(cursor, block, env, activeEnv);
      activeEnv = updated.nextEnv;
      bodyTw = updated.nextBodyTw;
    } else if (block.kind === "opaque") {
      paginateOpaque(cursor, blockIndex, block, bodyTw);
    } else {
      paginateParagraph(cursor, blockIndex, block.paragraph, activeEnv, bodyTw, blocks.slice(blockIndex + 1));
    }
  });
  clampCurrentPageFootnotesOverflow(cursor);
  let safetyGuard = 0;
  while (cursor.pendingFootnoteContinuations.length > 0 && safetyGuard < 64) {
    newPage(cursor, false);
    clampCurrentPageFootnotesOverflow(cursor);
    safetyGuard += 1;
  }
  const lastPage = cursor.pages[cursor.pages.length - 1];
  if (cursor.columnCount > 1 && hasUniformColumnWidths(activeEnv.columns) && lastPage && lastPage.endedByBreakKind !== "column" && lastPage.endedByBreakKind !== "page") {
    balancePageColumns(lastPage, cursor.columnCount, cursor.sectionStartItemIdx, cursor.sectionOffsetYTw);
  }
  populateSectionTotalPages(cursor.pages);
  applyEachPageFootnoteRestart(cursor.pages, activeEnv);
  return cursor.pages;
}

function applyEachPageFootnoteRestart(pages: TypoPage[], env: TypoLayoutEnvironment): void {
  const config = env.section.notesConfig;
  const rule = config?.numberingRule;
  if (rule !== "eachPage" && rule !== "eachSection") return;
  const startAt = config?.startAt ?? 1;
  const fmt = config?.footnoteFormat ?? "circled";
  let lastSec = -1;
  let seqInBucket = 0;
  for (const page of pages) {
    const curSec = page.sectionIndex ?? 0;
    if (rule === "eachPage" || curSec !== lastSec) {
      seqInBucket = 0;
      lastSec = curSec;
    }
    if (!page.footnotes || page.footnotes.length === 0) continue;
    const markerMap = new Map<string, string>();
    for (const fn of page.footnotes) {
      const newMarker = formatNoteSequenceMarker(startAt + seqInBucket, fmt);
      seqInBucket += 1;
      markerMap.set(fn.id, newMarker);
      fn.marker = newMarker;
    }
    for (const item of page.items) {
      if (item.kind !== "line") continue;
      for (const glyph of item.line.glyphs) {
        const entry = item.paragraph.runs[glyph.runIndex]?.props.footnoteEntry;
        const mapped = entry ? markerMap.get(entry.id) : undefined;
        if (entry && mapped) {
          entry.marker = mapped;
          glyph.text = mapped;
        }
      }
    }
  }
}
