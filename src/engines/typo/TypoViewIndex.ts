import type { TextDirectionMode } from "../TextDirectionSettings";
import { resolveTypoFontFace, runFontSizeTw } from "./TypoFontMetrics";
import { getColumnCount, getColumnLeftTw, getColumnWidthTw, type TypoColumnLayout } from "./TypoColumns";
import type { TypoFontFace, TypoLineLayout, TypoParagraph, TypoPositionedGlyph } from "./TypoModel";
import { resolveEnvForOrientation, type TypoPage } from "./TypoPaginator";
import type { TypoLayoutEnvironment } from "./TypoParagraphLayouter";
import { isVerticalSectionDirection } from "./TypoVerticalRenderer";
import {
  computeVerticalColumnMetrics,
  computeVerticalColumnSpanYTw,
  mapLogicalOffsetToVerticalBoundaryYTw,
  mapVerticalClickYToLogicalXTw,
  type VerticalColumnMetrics
} from "./TypoVerticalGeometry";

export type TypoColumnsConfig = TypoColumnLayout;

export interface TypoViewPosition {
  block: number;
  offset: number;
  upstream?: boolean;
}

export interface TypoViewLine {
  index: number;
  pageIndex: number;
  block: number;
  paragraph: TypoParagraph;
  line: TypoLineLayout;
  lineIndex: number;
  columnIndex: number;
  leftTw: number;
  topTw: number;
  glyphStarts: number[];
  startOffset: number;
  endOffset: number;
  caretEndOffset: number;
  columnsOverride?: TypoColumnLayout;
  writingDirection?: TextDirectionMode;
  verticalMetrics?: VerticalColumnMetrics;
}

export interface TypoViewBox {
  pageIndex: number;
  block: number;
  leftTw: number;
  topTw: number;
  widthTw: number;
  heightTw: number;
}

export interface TypoViewIndex {
  lines: TypoViewLine[];
  boxes: TypoViewBox[];
  linesByBlock: Map<number, TypoViewLine[]>;
  linesByPage: TypoViewLine[][];
  paragraphBlocks: number[];
  texts: Map<number, string>;
  pageCount: number;
  env: TypoLayoutEnvironment;
  pageEnvs: TypoLayoutEnvironment[];
}

export interface TypoViewRect {
  pageIndex: number;
  leftTw: number;
  topTw: number;
  widthTw: number;
  heightTw: number;
}

export interface TypoCaretGeometry extends TypoViewRect {
  face: TypoFontFace;
  fontSizeTw: number;
  line: TypoViewLine;
}

const MARK_WIDTH_EM = 0.5;

export function paragraphText(para: TypoParagraph): string {
  return para.runs.map((runItem) => runItem.text).join("");
}

function runStartOffsets(para: TypoParagraph): number[] {
  const starts: number[] = [];
  let acc = 0;
  for (const runItem of para.runs) {
    starts.push(acc);
    acc += runItem.text.length;
  }
  return starts;
}

type TypoPageLineItem = Extract<TypoPage["items"][number], { kind: "line" }>;

function buildViewLine(
  item: TypoPageLineItem,
  pageIndex: number,
  lineOrder: number,
  starts: number[],
  prev: TypoViewLine | undefined,
  env: TypoLayoutEnvironment
): TypoViewLine {
  const glyphs = item.line.glyphs;
  const glyphStarts = glyphs.map((glyphItem) => (starts[glyphItem.runIndex] ?? 0) + glyphItem.charOffset);
  const startOffset = glyphStarts[0] ?? (prev ? prev.endOffset : 0);
  const last = glyphs[glyphs.length - 1];
  const endOffset = last ? glyphStarts[glyphs.length - 1]! + last.text.length : startOffset;
  const writingDir = env.section.writingDirection;
  const isVert = isVerticalSectionDirection(writingDir);
  const verticalMetrics = isVert ? computeVerticalColumnMetrics(env.section, item.topTw, item.line) : undefined;
  const vertSpan = verticalMetrics ? computeVerticalColumnSpanYTw(verticalMetrics, item.line.availableTw) : undefined;
  return {
    index: lineOrder,
    pageIndex,
    block: item.blockIndex,
    paragraph: item.paragraph,
    line: item.line,
    lineIndex: item.lineIndex,
    columnIndex: item.columnIndex,
    leftTw: verticalMetrics ? verticalMetrics.colLeftTw : getColumnLeftTw(env, item.columnIndex, pageIndex) + item.line.leftTw,
    topTw: vertSpan ? vertSpan.minYTw : env.section.marginTopTw + item.topTw,
    glyphStarts,
    startOffset,
    endOffset,
    caretEndOffset: last?.kind === "lineBreak" ? endOffset - 1 : endOffset,
    columnsOverride: item.columnsOverride,
    ...(writingDir ? { writingDirection: writingDir } : {}),
    ...(verticalMetrics ? { verticalMetrics } : {})
  };
}

function buildOpaqueViewBox(
  item: Extract<TypoPage["items"][number], { kind: "opaque" }>,
  pageIndex: number,
  itemEnv: TypoLayoutEnvironment
): TypoViewBox {
  const sec = itemEnv.section;
  if (isVerticalSectionDirection(sec.writingDirection)) {
    const isRtl = sec.writingDirection === "verticalRl" || sec.writingDirection === "rotate90";
    const leftTw = isRtl
      ? Math.max(sec.marginLeftTw, sec.pageWidthTw - sec.marginRightTw - item.topTw - item.heightTw)
      : sec.marginLeftTw + item.topTw;
    return {
      pageIndex,
      block: item.blockIndex,
      leftTw,
      topTw: sec.marginTopTw,
      widthTw: item.heightTw,
      heightTw: Math.max(240, sec.pageHeightTw - sec.marginTopTw - sec.marginBottomTw)
    };
  }
  return {
    pageIndex,
    block: item.blockIndex,
    leftTw: getColumnLeftTw(itemEnv, item.columnIndex, pageIndex),
    topTw: sec.marginTopTw + item.topTw,
    widthTw: getColumnWidthTw(itemEnv, item.columnIndex),
    heightTw: item.heightTw
  };
}

export function buildTypoViewIndex(pages: TypoPage[], env: TypoLayoutEnvironment): TypoViewIndex {
  const lines: TypoViewLine[] = [];
  const boxes: TypoViewBox[] = [];
  const linesByBlock = new Map<number, TypoViewLine[]>();
  const linesByPage: TypoViewLine[][] = pages.map(() => []);
  const pageEnvs: TypoLayoutEnvironment[] = [];
  const texts = new Map<number, string>();
  const runStarts = new Map<number, number[]>();
  for (const page of pages) {
    const pageEnv = resolveEnvForOrientation(env, page.orientationOverride, page.sectionWidthTw, page.sectionHeightTw);
    pageEnvs.push(pageEnv);
    for (const item of page.items) {
      const itemEnv: TypoLayoutEnvironment = item.columnsOverride
        ? { ...pageEnv, columns: item.columnsOverride.widthsTw.length > 1 ? item.columnsOverride : undefined, columnWidthTw: item.columnsOverride.widthsTw[0] ?? pageEnv.columnWidthTw }
        : pageEnv;
      if (item.kind === "opaque") {
        boxes.push(buildOpaqueViewBox(item, page.index, itemEnv));
        continue;
      }
      if (!runStarts.has(item.blockIndex)) {
        runStarts.set(item.blockIndex, runStartOffsets(item.paragraph));
        texts.set(item.blockIndex, paragraphText(item.paragraph));
      }
      const blockLines = linesByBlock.get(item.blockIndex) ?? [];
      const viewLine = buildViewLine(item, page.index, lines.length, runStarts.get(item.blockIndex) ?? [], blockLines[blockLines.length - 1], itemEnv);
      lines.push(viewLine);
      blockLines.push(viewLine);
      linesByBlock.set(item.blockIndex, blockLines);
      linesByPage[page.index]!.push(viewLine);
    }
  }
  const paragraphBlocks = Array.from(linesByBlock.keys()).sort((leftVal, rightVal) => leftVal - rightVal);
  return { lines, boxes, linesByBlock, linesByPage, paragraphBlocks, texts, pageCount: pages.length, env, pageEnvs };
}

export function comparePositions(posFirst: TypoViewPosition, posSecond: TypoViewPosition): number {
  return posFirst.block - posSecond.block || posFirst.offset - posSecond.offset;
}

export function orderPositions(posFirst: TypoViewPosition, posSecond: TypoViewPosition): [TypoViewPosition, TypoViewPosition] {
  return comparePositions(posFirst, posSecond) <= 0 ? [posFirst, posSecond] : [posSecond, posFirst];
}

function prefixWidthTw(index: TypoViewIndex, glyph: TypoPositionedGlyph, length: number): number {
  const width = index.env.measurer.measureAdvanceTw(glyph.text.slice(0, length), glyph.face, glyph.fontSizeTw);
  return Math.min(width, glyph.widthTw);
}

function emptyLineX(viewLine: TypoViewLine): number {
  const jc = viewLine.paragraph.props.jc;
  if (jc === "center") return viewLine.line.availableTw / 2;
  if (jc === "right") return viewLine.line.availableTw;
  return 0;
}

export function lineCaretX(index: TypoViewIndex, viewLine: TypoViewLine, offset: number): number {
  const glyphs = viewLine.line.glyphs;
  if (glyphs.length === 0) return emptyLineX(viewLine);
  let rawXTw = 0;
  let isFound = false;
  for (let k = 0; k < glyphs.length; k += 1) {
    const glyphStart = viewLine.glyphStarts[k]!;
    const glyph = glyphs[k]!;
    if (offset <= glyphStart) {
      rawXTw = glyph.xTw;
      isFound = true;
      break;
    }
    if (offset < glyphStart + glyph.text.length) {
      rawXTw = glyph.xTw + prefixWidthTw(index, glyph, offset - glyphStart);
      isFound = true;
      break;
    }
  }
  if (!isFound) {
    const lastGlyph = glyphs[glyphs.length - 1]!;
    rawXTw = lastGlyph.xTw + lastGlyph.widthTw;
  }
  return Math.min(rawXTw, viewLine.line.availableTw);
}

export function resolveCaretLine(index: TypoViewIndex, pos: TypoViewPosition): TypoViewLine | null {
  const blockLines = index.linesByBlock.get(pos.block);
  if (!blockLines || blockLines.length === 0) return null;
  for (let i = 0; i < blockLines.length; i += 1) {
    const viewLine = blockLines[i]!;
    const next = blockLines[i + 1];
    if (!next) return viewLine;
    if (pos.offset > viewLine.caretEndOffset) continue;
    const atSoftWrap = pos.offset === viewLine.endOffset && viewLine.caretEndOffset === viewLine.endOffset && next.startOffset === pos.offset;
    return atSoftWrap && !pos.upstream ? next : viewLine;
  }
  return blockLines[blockLines.length - 1]!;
}

function caretFont(viewLine: TypoViewLine, offset: number): { face: TypoFontFace; fontSizeTw: number } {
  const glyphs = viewLine.line.glyphs;
  let fallback: TypoPositionedGlyph | undefined;
  for (let k = 0; k < glyphs.length; k += 1) {
    const glyphItem = glyphs[k]!;
    if (glyphItem.kind === "lineBreak") continue;
    const gs = viewLine.glyphStarts[k]!;
    if (gs < offset && offset <= gs + glyphItem.text.length) return { face: glyphItem.face, fontSizeTw: glyphItem.fontSizeTw };
    if (!fallback && gs >= offset) fallback = glyphItem;
  }
  if (fallback) return { face: fallback.face, fontSizeTw: fallback.fontSizeTw };
  const mark = viewLine.paragraph.markProps;
  return { face: resolveTypoFontFace(mark, true), fontSizeTw: runFontSizeTw(mark) };
}

export function caretGeometry(index: TypoViewIndex, pos: TypoViewPosition): TypoCaretGeometry | null {
  const viewLine = resolveCaretLine(index, pos);
  if (!viewLine) return null;
  const offset = Math.min(Math.max(pos.offset, viewLine.startOffset), viewLine.caretEndOffset);
  const font = caretFont(viewLine, offset);
  const logicalXTw = lineCaretX(index, viewLine, offset);
  if (viewLine.verticalMetrics) {
    const boundaryYTw = mapLogicalOffsetToVerticalBoundaryYTw(viewLine.verticalMetrics, logicalXTw);
    return {
      pageIndex: viewLine.pageIndex,
      leftTw: viewLine.verticalMetrics.colLeftTw,
      topTw: boundaryYTw,
      widthTw: viewLine.verticalMetrics.colWidthTw,
      heightTw: 20,
      face: font.face,
      fontSizeTw: font.fontSizeTw,
      line: viewLine
    };
  }
  const ext = index.env.measurer.measureExtentsTw(font.face, font.fontSizeTw);
  const baseline = viewLine.topTw + viewLine.line.baselineTw;
  return {
    pageIndex: viewLine.pageIndex,
    leftTw: viewLine.leftTw + logicalXTw,
    topTw: baseline - ext.ascentTw,
    widthTw: 0,
    heightTw: ext.ascentTw + ext.descentTw,
    face: font.face,
    fontSizeTw: font.fontSizeTw,
    line: viewLine
  };
}

export function hitTestLine(index: TypoViewIndex, viewLine: TypoViewLine, xTw: number, yTw?: number): TypoViewPosition {
  const localCoordTw = viewLine.verticalMetrics && yTw !== undefined
    ? mapVerticalClickYToLogicalXTw(viewLine.verticalMetrics, yTw)
    : xTw - viewLine.leftTw;
  let bestOffset = viewLine.startOffset;
  let bestDist = Number.POSITIVE_INFINITY;
  const consider = (offset: number, gx: number): void => {
    const dist = Math.abs(localCoordTw - gx);
    if (dist < bestDist) {
      bestDist = dist;
      bestOffset = offset;
    }
  };
  const glyphs = viewLine.line.glyphs;
  for (let k = 0; k < glyphs.length; k += 1) {
    const glyphItem = glyphs[k]!;
    if (glyphItem.kind === "lineBreak") continue;
    const gs = viewLine.glyphStarts[k]!;
    consider(gs, glyphItem.xTw);
    const chars = Array.from(glyphItem.text);
    let acc = 0;
    for (let j = 0; j < chars.length - 1; j += 1) {
      acc += chars[j]!.length;
      consider(gs + acc, glyphItem.xTw + prefixWidthTw(index, glyphItem, acc));
    }
    consider(gs + glyphItem.text.length, glyphItem.xTw + glyphItem.widthTw);
  }
  const offset = Math.min(bestOffset, viewLine.caretEndOffset);
  const isSoftWrapEnd = offset === viewLine.endOffset && viewLine.caretEndOffset === viewLine.endOffset && !viewLine.line.isLastLine;
  return isSoftWrapEnd ? { block: viewLine.block, offset, upstream: true } : { block: viewLine.block, offset };
}

function verticalDistance(viewLine: TypoViewLine, yTw: number): number {
  if (yTw < viewLine.topTw) return viewLine.topTw - yTw;
  const bottom = viewLine.topTw + viewLine.line.heightTw;
  return yTw >= bottom ? yTw - bottom : 0;
}

function nearestLineOnPage(lines: TypoViewLine[], yTw: number): TypoViewLine {
  let best = lines[0]!;
  let bestDist = verticalDistance(best, yTw);
  for (const viewLine of lines) {
    const dist = verticalDistance(viewLine, yTw);
    if (dist < bestDist) {
      best = viewLine;
      bestDist = dist;
    }
  }
  return best;
}

function nearestVerticalColumnOnPage(lines: TypoViewLine[], xTw: number, yTw: number): TypoViewLine {
  let best = lines[0]!;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const viewLine of lines) {
    const metrics = viewLine.verticalMetrics!;
    const colRightTw = metrics.colLeftTw + metrics.colWidthTw;
    const dx = xTw < metrics.colLeftTw ? metrics.colLeftTw - xTw : xTw > colRightTw ? xTw - colRightTw : 0;
    const span = computeVerticalColumnSpanYTw(metrics, viewLine.line.availableTw);
    const dy = yTw < span.minYTw ? span.minYTw - yTw : yTw > span.maxYTw ? yTw - span.maxYTw : 0;
    const score = dx * 10000 + dy;
    if (score < bestScore) {
      bestScore = score;
      best = viewLine;
    }
  }
  return best;
}

function resolveLineColumnEnv(baseEnv: TypoLayoutEnvironment, cols?: TypoColumnLayout): TypoLayoutEnvironment {
  if (!cols) return baseEnv;
  return {
    ...baseEnv,
    columns: cols.widthsTw.length > 1 ? cols : undefined,
    columnWidthTw: cols.widthsTw[0] ?? baseEnv.columnWidthTw
  };
}

function linesInNearestColumn(
  index: TypoViewIndex,
  pageLines: TypoViewLine[],
  xTw: number,
  pageIndex = 0,
  yTw?: number
): TypoViewLine[] {
  const activeEnv = index.pageEnvs[pageIndex] ?? index.env;
  const yProbeCols = yTw !== undefined && pageLines.length > 0 ? nearestLineOnPage(pageLines, yTw).columnsOverride : undefined;
  const multiLineCols = pageLines.find((ln) => (ln.columnsOverride?.widthsTw.length ?? 0) > 1)?.columnsOverride;
  const effectiveCols = yProbeCols ?? multiLineCols ?? activeEnv.columns;
  const effectiveEnv = resolveLineColumnEnv(activeEnv, effectiveCols);
  const scopedLines = yProbeCols
    ? pageLines.filter((ln) => (ln.columnsOverride?.widthsTw.length ?? 1) === yProbeCols.widthsTw.length)
    : pageLines;
  const candidates = scopedLines.length > 0 ? scopedLines : pageLines;
  const maxColIdx = candidates.reduce((maxVal, ln) => Math.max(maxVal, ln.columnIndex), 0);
  const count = Math.max(getColumnCount(effectiveEnv), maxColIdx + 1);
  if (count <= 1) return candidates;
  let bestColumn = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let col = 0; col < count; col += 1) {
    const leftTw = getColumnLeftTw(effectiveEnv, col, pageIndex);
    const rightTw = leftTw + getColumnWidthTw(effectiveEnv, col);
    const dist = xTw < leftTw ? leftTw - xTw : xTw > rightTw ? xTw - rightTw : 0;
    if (dist < bestDist) {
      bestDist = dist;
      bestColumn = col;
    }
  }
  const columnLines = candidates.filter((viewLine) => viewLine.columnIndex === bestColumn);
  return columnLines.length > 0 ? columnLines : candidates;
}

export interface TypoHitTestPointResult extends TypoViewPosition {
  columnIndex: number;
  line: TypoViewLine;
}

function createOpaqueBoxDummyParagraph(): TypoParagraph {
  return {
    runs: [],
    props: {
      jc: "left",
      indLeftTw: 0,
      indRightTw: 0,
      indFirstLineTw: 0,
      spacingBeforeTw: 0,
      spacingAfterTw: 0,
      lineRule: "auto",
      lineValue: 240,
      snapToGrid: false,
      kinsoku: true,
      overflowPunct: false,
      autoSpaceDE: false,
      autoSpaceDN: false,
      widowControl: true
    },
    markProps: { eastAsiaFont: "宋体", asciiFont: "Calibri", fontSizeHalfPt: 21, bold: false, italic: false, color: "#000000" }
  };
}

function hitTestNearestBoxOnOpaquePage(
  _indexUnused: TypoViewIndex,
  pageBoxes: readonly TypoViewBox[],
  yTw: number
): TypoHitTestPointResult {
  let nearestBox = pageBoxes[0]!;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const boxItem of pageBoxes) {
    const bottomTw = boxItem.topTw + boxItem.heightTw;
    const dist = yTw < boxItem.topTw ? boxItem.topTw - yTw : yTw > bottomTw ? yTw - bottomTw : 0;
    if (dist < bestDist) {
      bestDist = dist;
      nearestBox = boxItem;
    }
  }
  const dummyLine: TypoViewLine = {
    index: -1,
    pageIndex: nearestBox.pageIndex,
    block: nearestBox.block,
    paragraph: createOpaqueBoxDummyParagraph(),
    line: {
      heightTw: nearestBox.heightTw,
      baselineTw: Math.round(nearestBox.heightTw * 0.8),
      leftTw: 0,
      availableTw: nearestBox.widthTw,
      naturalWidthTw: nearestBox.widthTw,
      glyphs: [],
      isLastLine: true,
      endsWithLineBreak: false,
      hasHangingPunct: false,
      topTw: nearestBox.topTw
    },
    lineIndex: 0,
    columnIndex: 0,
    leftTw: nearestBox.leftTw,
    topTw: nearestBox.topTw,
    glyphStarts: [],
    startOffset: 0,
    endOffset: 0,
    caretEndOffset: 0
  };
  return { block: nearestBox.block, offset: 0, columnIndex: 0, line: dummyLine };
}

export function hitTestPagePoint(
  index: TypoViewIndex,
  pageIndex: number,
  xTw: number,
  yTw: number
): TypoHitTestPointResult | null {
  const pageLines = index.linesByPage[pageIndex] ?? [];
  if (pageLines.length > 0) {
    if (pageLines[0]?.verticalMetrics) {
      const hitVertLine = nearestVerticalColumnOnPage(pageLines, xTw, yTw);
      return { ...hitTestLine(index, hitVertLine, xTw, yTw), columnIndex: hitVertLine.columnIndex, line: hitVertLine };
    }
    const hitLine = nearestLineOnPage(linesInNearestColumn(index, pageLines, xTw, pageIndex, yTw), yTw);
    return { ...hitTestLine(index, hitLine, xTw, yTw), columnIndex: hitLine.columnIndex, line: hitLine };
  }
  const pageBoxes = index.boxes.filter((boxItem) => boxItem.pageIndex === pageIndex);
  if (pageBoxes.length > 0) {
    return hitTestNearestBoxOnOpaquePage(index, pageBoxes, yTw);
  }
  for (let pageCursor = pageIndex - 1; pageCursor >= 0; pageCursor -= 1) {
    const prevLines = index.linesByPage[pageCursor];
    if (prevLines && prevLines.length > 0) {
      const hitLine = prevLines[prevLines.length - 1]!;
      return { ...hitTestLine(index, hitLine, xTw, yTw), columnIndex: hitLine.columnIndex, line: hitLine };
    }
  }
  for (let pageCursor = pageIndex + 1; pageCursor < index.linesByPage.length; pageCursor += 1) {
    const nextLines = index.linesByPage[pageCursor];
    if (nextLines && nextLines.length > 0) {
      const hitLine = nextLines[0]!;
      return { ...hitTestLine(index, hitLine, xTw, yTw), columnIndex: hitLine.columnIndex, line: hitLine };
    }
  }
  return null;
}

export function hitTestPage(index: TypoViewIndex, pageIndex: number, xTw: number, yTw: number): TypoViewPosition | null {
  const hit = hitTestPagePoint(index, pageIndex, xTw, yTw);
  if (!hit) return null;
  return hit.upstream !== undefined
    ? { block: hit.block, offset: hit.offset, upstream: hit.upstream }
    : { block: hit.block, offset: hit.offset };
}

export interface TypoOpaqueSelectionSpan {
  minBlock: number;
  maxBlock: number;
}

export function selectionRects(
  index: TypoViewIndex,
  posA: TypoViewPosition,
  posB: TypoViewPosition,
  opaqueSpan?: TypoOpaqueSelectionSpan
): TypoViewRect[] {
  const [startPos, endPos] = orderPositions(posA, posB);
  if (comparePositions(startPos, endPos) === 0 && !opaqueSpan) return [];
  const rects: TypoViewRect[] = [];
  for (const viewLine of index.lines) {
    if (viewLine.block < startPos.block || viewLine.block > endPos.block) continue;
    const from = viewLine.block === startPos.block ? Math.max(startPos.offset, viewLine.startOffset) : viewLine.startOffset;
    const to = viewLine.block === endPos.block ? Math.min(endPos.offset, viewLine.endOffset) : viewLine.endOffset;
    if (from > to) continue;
    const passesEnd = to === viewLine.endOffset && (viewLine.block < endPos.block || endPos.offset > viewLine.endOffset);
    const endsWithMark = viewLine.line.isLastLine || viewLine.caretEndOffset < viewLine.endOffset;
    const markTw = passesEnd && endsWithMark ? runFontSizeTw(viewLine.paragraph.markProps) * MARK_WIDTH_EM : 0;
    const x1 = lineCaretX(index, viewLine, from);
    const x2 = lineCaretX(index, viewLine, Math.min(to, viewLine.caretEndOffset));
    const spanTw = x2 - x1 + markTw;
    if (spanTw <= 0) continue;
    if (viewLine.verticalMetrics) {
      const yA = mapLogicalOffsetToVerticalBoundaryYTw(viewLine.verticalMetrics, x1);
      const yB = mapLogicalOffsetToVerticalBoundaryYTw(viewLine.verticalMetrics, x1 + spanTw);
      rects.push({
        pageIndex: viewLine.pageIndex,
        leftTw: viewLine.verticalMetrics.colLeftTw,
        topTw: Math.min(yA, yB),
        widthTw: viewLine.verticalMetrics.colWidthTw,
        heightTw: Math.abs(yB - yA)
      });
    } else {
      rects.push({ pageIndex: viewLine.pageIndex, leftTw: viewLine.leftTw + x1, topTw: viewLine.topTw, widthTw: spanTw, heightTw: viewLine.line.heightTw });
    }
  }
  for (const box of index.boxes) {
    const isBetween = box.block > startPos.block && box.block < endPos.block;
    const isCoveredBySpan = Boolean(opaqueSpan && box.block >= opaqueSpan.minBlock && box.block <= opaqueSpan.maxBlock);
    if (isBetween || isCoveredBySpan) {
      rects.push({ pageIndex: box.pageIndex, leftTw: box.leftTw, topTw: box.topTw, widthTw: box.widthTw, heightTw: box.heightTw });
    }
  }
  return rects;
}

export function paragraphLength(index: TypoViewIndex, block: number): number {
  return index.texts.get(block)?.length ?? 0;
}

export function documentStart(index: TypoViewIndex): TypoViewPosition | null {
  const first = index.paragraphBlocks[0];
  return first === undefined ? null : { block: first, offset: 0 };
}

export function documentEnd(index: TypoViewIndex): TypoViewPosition | null {
  const last = index.paragraphBlocks[index.paragraphBlocks.length - 1];
  return last === undefined ? null : { block: last, offset: paragraphLength(index, last) };
}

function neighborParagraph(index: TypoViewIndex, block: number, dir: -1 | 1): number | null {
  const list = index.paragraphBlocks;
  if (dir > 0) return list.find((blk) => blk > block) ?? null;
  for (let i = list.length - 1; i >= 0; i -= 1) if (list[i]! < block) return list[i]!;
  return null;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export function moveByChar(index: TypoViewIndex, pos: TypoViewPosition, dir: -1 | 1): TypoViewPosition {
  const text = index.texts.get(pos.block) ?? "";
  if (dir < 0) {
    if (pos.offset > 0) {
      const pair = pos.offset >= 2 && isLowSurrogate(text.charCodeAt(pos.offset - 1)) && isHighSurrogate(text.charCodeAt(pos.offset - 2));
      return { block: pos.block, offset: pos.offset - (pair ? 2 : 1) };
    }
    const prev = neighborParagraph(index, pos.block, -1);
    return prev === null ? { block: pos.block, offset: 0 } : { block: prev, offset: paragraphLength(index, prev) };
  }
  if (pos.offset < text.length) {
    const pair = isHighSurrogate(text.charCodeAt(pos.offset)) && isLowSurrogate(text.charCodeAt(pos.offset + 1));
    return { block: pos.block, offset: pos.offset + (pair ? 2 : 1) };
  }
  const next = neighborParagraph(index, pos.block, 1);
  return next === null ? { block: pos.block, offset: text.length } : { block: next, offset: 0 };
}

interface WordSegment {
  start: number;
  end: number;
  isSpace: boolean;
}

let cachedSegmenter: Intl.Segmenter | null = null;

function segmentWords(text: string): WordSegment[] {
  cachedSegmenter ??= new Intl.Segmenter("zh-CN", { granularity: "word" });
  return Array.from(cachedSegmenter.segment(text), (seg) => ({
    start: seg.index,
    end: seg.index + seg.segment.length,
    isSpace: /^\s+$/.test(seg.segment)
  }));
}

export function moveByWord(index: TypoViewIndex, pos: TypoViewPosition, dir: -1 | 1): TypoViewPosition {
  const text = index.texts.get(pos.block) ?? "";
  if ((dir < 0 && pos.offset === 0) || (dir > 0 && pos.offset >= text.length)) return moveByChar(index, pos, dir);
  const segs = segmentWords(text);
  if (dir > 0) {
    let k = segs.findIndex((segItem) => segItem.start <= pos.offset && pos.offset < segItem.end);
    if (k < 0) return moveByChar(index, pos, dir);
    let target = segs[k]!.end;
    while (segs[k + 1]?.isSpace) {
      k += 1;
      target = segs[k]!.end;
    }
    return { block: pos.block, offset: target };
  }
  let k = segs.findIndex((segItem) => segItem.start < pos.offset && pos.offset <= segItem.end);
  if (k < 0) return moveByChar(index, pos, dir);
  while (k > 0 && segs[k]!.isSpace) k -= 1;
  return { block: pos.block, offset: segs[k]!.start };
}

export function wordRangeAt(index: TypoViewIndex, pos: TypoViewPosition): [TypoViewPosition, TypoViewPosition] {
  const text = index.texts.get(pos.block) ?? "";
  if (text.length === 0) return [pos, pos];
  const probe = Math.min(pos.offset, text.length - 1);
  const seg = segmentWords(text).find((segItem) => segItem.start <= probe && probe < segItem.end);
  if (!seg) return [pos, pos];
  return [
    { block: pos.block, offset: seg.start },
    { block: pos.block, offset: seg.end }
  ];
}

export function paragraphRangeAt(index: TypoViewIndex, pos: TypoViewPosition): [TypoViewPosition, TypoViewPosition] {
  return [
    { block: pos.block, offset: 0 },
    { block: pos.block, offset: paragraphLength(index, pos.block) }
  ];
}

export function lineBoundary(index: TypoViewIndex, pos: TypoViewPosition, which: "start" | "end"): TypoViewPosition {
  const viewLine = resolveCaretLine(index, pos);
  if (!viewLine) return pos;
  if (which === "start") return { block: viewLine.block, offset: viewLine.startOffset };
  const isSoftWrapEnd = viewLine.caretEndOffset === viewLine.endOffset && !viewLine.line.isLastLine;
  return isSoftWrapEnd ? { block: viewLine.block, offset: viewLine.caretEndOffset, upstream: true } : { block: viewLine.block, offset: viewLine.caretEndOffset };
}

export function caretPageX(index: TypoViewIndex, pos: TypoViewPosition): number | null {
  const viewLine = resolveCaretLine(index, pos);
  if (!viewLine) return null;
  if (viewLine.verticalMetrics) {
    return mapLogicalOffsetToVerticalBoundaryYTw(viewLine.verticalMetrics, lineCaretX(index, viewLine, pos.offset));
  }
  return viewLine.leftTw + lineCaretX(index, viewLine, pos.offset);
}

export function moveByLine(index: TypoViewIndex, pos: TypoViewPosition, lineDelta: number, goalXTw: number): TypoViewPosition {
  const viewLine = resolveCaretLine(index, pos);
  if (!viewLine || index.lines.length === 0) return pos;
  const targetIndex = Math.min(Math.max(viewLine.index + lineDelta, 0), index.lines.length - 1);
  if (targetIndex === viewLine.index) {
    if (lineDelta < 0) return { block: viewLine.block, offset: viewLine.startOffset };
    if (lineDelta > 0) return lineBoundary(index, pos, "end");
    return pos;
  }
  const targetLine = index.lines[targetIndex]!;
  if (targetLine.verticalMetrics) {
    return hitTestLine(index, targetLine, targetLine.leftTw, goalXTw);
  }
  const curColOrigin = viewLine.leftTw - viewLine.line.leftTw;
  const targetColOrigin = targetLine.leftTw - targetLine.line.leftTw;
  return hitTestLine(index, targetLine, goalXTw + (targetColOrigin - curColOrigin));
}
