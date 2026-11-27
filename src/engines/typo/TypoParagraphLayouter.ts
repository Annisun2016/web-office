import { buildTypoAtoms } from "./TypoAtomizer";
import {
  computeTypoLineMetrics,
  isCharGridSnapActive,
  resolveCharPitchTw,
  type TypoLineFontSample
} from "./TypoDocGrid";
import { resolveTypoFontFace, runFontSizeTw, type TypoTextMeasurer } from "./TypoFontMetrics";
import type { TypoKinsokuRuleSet } from "./TypoKinsokuTables";
import { fitTypoLine, type TypoBreakContext, type TypoLineFrame, type TypoLineSlice } from "./TypoLineBreaker";
import { composeTypoLine } from "./TypoLineComposer";
import { resolveTypoMarkerPlacement } from "./TypoListMarker";
import type { TypoAtom, TypoLineLayout, TypoListMarker, TypoParagraph, TypoParagraphLayout } from "./TypoModel";
import {
  computeSingleZoneObstructionAtBand,
  getFloatingZoneMeta,
  isTopBottomFloatingZone
} from "./TypoSectionAndFootnoteLayout";
import { computeGlyphVerticalOffsetTw } from "./TypoTextAlignment";
import { classifyTypoChar, isEastAsianKind } from "./TypoCharClass";
import type { TypoDocumentSettings, TypoSectionGeometry } from "./TypoNormalDotmBaseline";
import type { TypoColumnLayout } from "./TypoColumns";

/** 段落排版入口：原子化 → 折行 → 对齐 → 行高/网格吸附。 */

export interface TypoLayoutEnvironment {
  section: TypoSectionGeometry;
  settings: TypoDocumentSettings;
  kinsokuRules: TypoKinsokuRuleSet;
  measurer: TypoTextMeasurer;
  /** 当前栏宽 (单栏时等于版心宽度)。 */
  columnWidthTw: number;
  /** 分栏 (缺省为单栏)；分页时按栏切换 columnWidthTw。 */
  columns?: TypoColumnLayout;
  /**
   * 可选的段落排版缓存 (页面视图逐键重排时复用未改动段落的结果)。
   * 键由段落内容与属性决定；更换度量器、版式设置或栏宽时必须换用新缓存。
   */
  paragraphLayoutCache?: Map<string, TypoParagraphLayout>;
}

function paragraphCacheKey(para: TypoParagraph, env: TypoLayoutEnvironment): string {
  const runs = para.runs.map((runItem) => [runItem.text, runItem.props]);
  const floats = para.floatingZones?.map((zone) => {
    const meta = getFloatingZoneMeta(zone);
    return [
      zone.side,
      zone.widthTw,
      zone.heightTw,
      zone.gapTw,
      zone.layerMode ?? null,
      meta?.wrapMode ?? null,
      meta?.offsetXTw ?? null,
      meta?.consumedHeightTw ?? 0,
      meta?.wrapPolygon ?? null
    ];
  }) ?? null;
  return JSON.stringify([env.columnWidthTw, env.section.docGrid, env.section.writingDirection ?? "horizontal", env.settings.defaultTabStopTw, para.props, para.markProps, para.listMarker ?? null, para.dropCap ?? null, floats, runs]);
}

export const MAX_TYPO_LAYOUT_CACHE_ENTRIES = 4096;

/** 带缓存的段落排版；env 没有缓存时等同 layoutTypoParagraph。 */
export function layoutTypoParagraphCached(para: TypoParagraph, env: TypoLayoutEnvironment): TypoParagraphLayout {
  const cache = env.paragraphLayoutCache;
  if (!cache) return layoutTypoParagraph(para, env);
  const key = paragraphCacheKey(para, env);
  const hit = cache.get(key);
  if (hit) return hit;
  const layout = layoutTypoParagraph(para, env);
  if (cache.size >= MAX_TYPO_LAYOUT_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, layout);
  return layout;
}

/** 列表符号的宽度（缇）：页面视图绘制符号与行内符号让位共用。 */
export function measureTypoListMarkerTw(marker: TypoListMarker, measurer: TypoTextMeasurer): number {
  const isEastAsian = isEastAsianKind(classifyTypoChar(Array.from(marker.text)[0] ?? ""));
  return measurer.measureAdvanceTw(marker.text, resolveTypoFontFace(marker.props, isEastAsian), runFontSizeTw(marker.props));
}

function computeFloatObstructionAtBand(
  para: TypoParagraph,
  env: TypoLayoutEnvironment,
  bandTopTw: number,
  bandHeightTw: number
): { leftExtraTw: number; rightExtraTw: number } {
  if (!para.floatingZones || para.floatingZones.length === 0) {
    return { leftExtraTw: 0, rightExtraTw: 0 };
  }
  const bandBotTw = bandTopTw + Math.max(120, bandHeightTw);
  let leftExtraTw = 0;
  let rightExtraTw = 0;
  for (const zone of para.floatingZones) {
    const obs = computeSingleZoneObstructionAtBand(zone, env.columnWidthTw, bandTopTw, bandBotTw);
    leftExtraTw += obs.leftTw;
    rightExtraTw += obs.rightTw;
  }
  return { leftExtraTw, rightExtraTw };
}

function buildLineFrameAtY(
  para: TypoParagraph,
  env: TypoLayoutEnvironment,
  lineIndex: number,
  bandTopTw: number,
  estHeightTw: number
): TypoLineFrame {
  const { indLeftTw, indRightTw, indFirstLineTw, jc } = para.props;
  let baseTextLeftTw = indLeftTw;
  if (lineIndex === 0) {
    if (para.listMarker) {
      baseTextLeftTw = resolveTypoMarkerPlacement(para.listMarker, indLeftTw, indFirstLineTw, env.measurer, {
        defaultTabStopTw: env.settings.defaultTabStopTw,
        tabStops: para.props.tabStops
      }).firstLineTextLeftTw;
    } else if (jc === "center" && indFirstLineTw > 0) {
      baseTextLeftTw = Math.max(0, indLeftTw);
    } else {
      baseTextLeftTw = Math.max(0, indLeftTw + indFirstLineTw);
    }
  }
  const effectiveBandTopTw =
    para.dropCap?.mode === "dropped" && lineIndex < para.dropCap.lines
      ? Math.min(bandTopTw, lineIndex * Math.max(240, env.section.docGrid.linePitchTw || 240))
      : bandTopTw;
  const floatObs = computeFloatObstructionAtBand(para, env, effectiveBandTopTw, estHeightTw);
  const hasSyntheticDropZone = Boolean(
    para.floatingZones?.some((zone) => !zone.source && zone.side === "left" && para.dropCap && zone.widthTw === para.dropCap.lines * 260)
  );
  const nativeDropExtraTw =
    para.dropCap?.mode === "dropped" && lineIndex < para.dropCap.lines && !hasSyntheticDropZone
      ? para.dropCap.lines * 260 + (para.dropCap.distTw ?? 0)
      : 0;
  const finalLeftTw = baseTextLeftTw + floatObs.leftExtraTw + nativeDropExtraTw;
  const availRaw = env.columnWidthTw - finalLeftTw - indRightTw - floatObs.rightExtraTw;
  return {
    availableTw: Math.max(420, availRaw),
    leftTw: finalLeftTw
  };
}

function collectFontSamples(atoms: TypoAtom[], slice: TypoLineSlice, para: TypoParagraph): TypoLineFontSample[] {
  const samples: TypoLineFontSample[] = [];
  for (let i = slice.start; i < slice.end; i += 1) {
    const atom = atoms[i]!;
    const ruby = para.runs[atom.runIndex]?.props.ruby;
    const rubySizeTw = ruby ? (ruby.hps ? ruby.hps * 10 : Math.round(atom.fontSizeTw * 0.5)) : 0;
    const rubyGapTw = ruby?.hpsRaise ? Math.max(0, ruby.hpsRaise * 10 - atom.fontSizeTw) : Math.round(rubySizeTw * 0.2);
    const rubyExtraAscentTw = ruby ? rubySizeTw + rubyGapTw : 0;
    samples.push({ face: atom.face, fontSizeTw: atom.fontSizeTw, isEastAsian: atom.isEastAsian, rubyExtraAscentTw });
  }
  if (samples.length === 0) {
    samples.push({ face: resolveTypoFontFace(para.markProps, true), fontSizeTw: runFontSizeTw(para.markProps), isEastAsian: true });
  }
  return samples;
}

function breakLinesWithExactY(
  atoms: TypoAtom[],
  para: TypoParagraph,
  env: TypoLayoutEnvironment,
  breakCtx: TypoBreakContext
): { slices: TypoLineSlice[]; frames: TypoLineFrame[]; metricsList: Array<{ heightTw: number; baselineTw: number }> } {
  const slices: TypoLineSlice[] = [];
  const frames: TypoLineFrame[] = [];
  const metricsList: Array<{ heightTw: number; baselineTw: number }> = [];
  const defaultStepTw = Math.max(240, env.section.docGrid.linePitchTw || 312);
  let start = 0;
  let accYTw = 0;
  while (start < atoms.length) {
    const prevHeightTw = metricsList[metricsList.length - 1]?.heightTw ?? defaultStepTw;
    const frame = buildLineFrameAtY(para, env, slices.length, accYTw, prevHeightTw);
    const slice = fitTypoLine(atoms, start, frame, breakCtx);
    const metrics = computeTypoLineMetrics(collectFontSamples(atoms, slice, para), para.props, env.section, env.measurer);
    slices.push(slice);
    frames.push(frame);
    metricsList.push(metrics);
    accYTw += metrics.heightTw;
    start = slice.end;
  }
  const lastSlice = slices[slices.length - 1];
  if (slices.length === 0 || lastSlice.endsWithLineBreak) {
    const prevHeightTw = metricsList[metricsList.length - 1]?.heightTw ?? defaultStepTw;
    const emptySlice: TypoLineSlice = { start: atoms.length, end: atoms.length, hangsLastAtom: false, endsWithLineBreak: false };
    const frame = buildLineFrameAtY(para, env, slices.length, accYTw, prevHeightTw);
    const metrics = computeTypoLineMetrics(collectFontSamples(atoms, emptySlice, para), para.props, env.section, env.measurer);
    slices.push(emptySlice);
    frames.push(frame);
    metricsList.push(metrics);
  }
  return { slices, frames, metricsList };
}

function layoutSingleLine(
  atoms: TypoAtom[],
  slices: TypoLineSlice[],
  frames: TypoLineFrame[],
  metricsList: Array<{ heightTw: number; baselineTw: number }>,
  lineIndex: number,
  para: TypoParagraph,
  env: TypoLayoutEnvironment
): Omit<TypoLineLayout, "topTw"> {
  const slice = slices[lineIndex];
  const frame = frames[lineIndex];
  const metrics = metricsList[lineIndex];
  const isLastLine = lineIndex === slices.length - 1;
  const isPunctCompressing = env.settings.compressPunctuation && !para.props.noPunctuationKerning;
  const composed = composeTypoLine(atoms, slice, frame, {
    jc: para.props.jc,
    isLastLine,
    doNotExpandShiftReturn: env.settings.doNotExpandShiftReturn,
    defaultTabStopTw: env.settings.defaultTabStopTw,
    tabStops: para.props.tabStops,
    compressPunctuation: isPunctCompressing
  });
  if (para.props.textAlignment && para.props.textAlignment !== "baseline" && para.props.textAlignment !== "auto") {
    for (const glyph of composed.glyphs) {
      const ext = env.measurer.measureExtentsTw(glyph.face, glyph.fontSizeTw);
      glyph.yOffsetTw = computeGlyphVerticalOffsetTw(
        para.props.textAlignment,
        metrics.heightTw,
        metrics.baselineTw,
        ext.ascentTw,
        ext.descentTw
      );
    }
  }
  return {
    heightTw: metrics.heightTw,
    baselineTw: metrics.baselineTw,
    leftTw: frame.leftTw,
    availableTw: frame.availableTw,
    naturalWidthTw: composed.naturalWidthTw,
    glyphs: composed.glyphs,
    isLastLine,
    endsWithLineBreak: slice.endsWithLineBreak,
    hasHangingPunct: slice.hangsLastAtom
  };
}

export function layoutTypoParagraph(para: TypoParagraph, env: TypoLayoutEnvironment): TypoParagraphLayout {
  const charPitchTw = isCharGridSnapActive(para.props, env.section)
    ? resolveCharPitchTw(env.section, env.columnWidthTw)
    : undefined;
  const isPunctCompressing = env.settings.compressPunctuation && !para.props.noPunctuationKerning;
  const atoms = buildTypoAtoms(para, env.measurer, {
    kinsoku: env.kinsokuRules,
    compressPunctuation: isPunctCompressing,
    charPitchTw
  });
  const breakCtx: TypoBreakContext = {
    measurer: env.measurer,
    kinsoku: para.props.kinsoku,
    overflowPunct: para.props.overflowPunct,
    defaultTabStopTw: env.settings.defaultTabStopTw,
    tabStops: para.props.tabStops,
    autoHyphenation: Boolean(para.props.autoHyphenation && !para.props.noHyphenate),
    compressPunctuation: isPunctCompressing
  };
  const { slices, frames, metricsList } = breakLinesWithExactY(atoms, para, env, breakCtx);
  const lines: TypoLineLayout[] = [];
  const topBottomDropTw = (para.floatingZones ?? [])
    .filter((zone) => isTopBottomFloatingZone(zone))
    .reduce((maxTw, zone) => Math.max(maxTw, zone.heightTw + zone.gapTw), 0);
  let cursorTw = para.props.spacingBeforeTw + topBottomDropTw;
  for (let i = 0; i < slices.length; i += 1) {
    const line = layoutSingleLine(atoms, slices, frames, metricsList, i, para, env);
    lines.push({ ...line, topTw: cursorTw });
    cursorTw += line.heightTw;
  }
  const linesHeightTw = cursorTw - para.props.spacingBeforeTw;
  return {
    spacingBeforeTw: para.props.spacingBeforeTw,
    spacingAfterTw: para.props.spacingAfterTw,
    lines,
    linesHeightTw,
    totalHeightTw: cursorTw + para.props.spacingAfterTw
  };
}
