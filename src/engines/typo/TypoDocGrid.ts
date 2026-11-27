import type { TypoLayoutExtents, TypoTextMeasurer } from "./TypoFontMetrics";
import type { TypoFontFace, TypoParagraphProps } from "./TypoModel";
import type { TypoSectionGeometry } from "./TypoNormalDotmBaseline";
import { LINE_SPACING_SINGLE_240THS } from "./TypoUnits";

/**
 * 行高计算与文档网格吸附 (w:docGrid type="lines" linePitch="312")。
 *
 * 东亚字体的“单倍行高”取 1.3 × (ascent + descent)。这个系数是由公开实测数据反推的
 * (https://www.cnblogs.com/geekchen01/p/19484549)：微软雅黑五号 (10.5pt) 的单倍行高为 18.012pt，
 * 18.012 / 10.5 = 1.7154，恰好等于雅黑 hhea (ascent + descent) 1.3196em × 1.3，因此超过一个 15.6pt 网格、占两行。
 * 对齐网格时占用 ceil(单倍行高 / linePitch) 个网格行。
 * 假设 (未经实测校准)：多倍行距按“网格行高 × 倍数”计算 (1.5 倍 = 23.4pt)；文字在行内垂直居中。
 */
export const EAST_ASIAN_LINE_HEIGHT_FACTOR = 1.3;
/** 网格吸附容差 1 twip：宋体小四 12pt × 1.3 = 15.6pt 恰好等于一个 312 twips 网格。 */
const GRID_SNAP_TOLERANCE_TW = 1;

export interface TypoLineFontSample {
  face: TypoFontFace;
  fontSizeTw: number;
  isEastAsian: boolean;
  rubyExtraAscentTw?: number;
}

export interface TypoLineMetrics {
  heightTw: number;
  baselineTw: number;
}

interface LineExtentAccumulator {
  ascentTw: number;
  descentTw: number;
  singleHeightTw: number;
}

function sampleSingleHeightTw(ext: TypoLayoutExtents, isEastAsianChar: boolean): number {
  const contentTw = ext.ascentTw + ext.descentTw;
  const isCjk = ext.isCjkFont ?? isEastAsianChar;
  return isCjk ? contentTw * EAST_ASIAN_LINE_HEIGHT_FACTOR : contentTw;
}

/** 行高与基线均以 OS/2 win 度量计算 (与主流字处理软件一致)。 */
function accumulateExtents(samples: TypoLineFontSample[], measurer: TypoTextMeasurer): LineExtentAccumulator {
  const acc: LineExtentAccumulator = { ascentTw: 0, descentTw: 0, singleHeightTw: 0 };
  for (const sample of samples) {
    const ext = measurer.measureLayoutExtentsTw(sample.face, sample.fontSizeTw);
    const extraRubyTw = sample.rubyExtraAscentTw && sample.rubyExtraAscentTw > 0 ? sample.rubyExtraAscentTw : 0;
    const effectiveAscentTw = ext.ascentTw + extraRubyTw;
    acc.ascentTw = Math.max(acc.ascentTw, effectiveAscentTw);
    acc.descentTw = Math.max(acc.descentTw, ext.descentTw);
    acc.singleHeightTw = Math.max(acc.singleHeightTw, sampleSingleHeightTw(ext, sample.isEastAsian) + extraRubyTw);
  }
  return acc;
}

export function isGridSnapActive(props: TypoParagraphProps, section: TypoSectionGeometry): boolean {
  return props.snapToGrid && section.docGrid.type !== "default" && section.docGrid.linePitchTw > 0;
}

export function isCharGridSnapActive(props: TypoParagraphProps, section: TypoSectionGeometry): boolean {
  return props.snapToGrid && (section.docGrid.type === "linesAndChars" || section.docGrid.type === "snapToChars");
}

export function computeCharGridPitchTw(columnWidthTw: number, charsPerLine: number): number {
  if (charsPerLine <= 0 || columnWidthTw <= 0) return 0;
  return Math.max(1, Math.floor(columnWidthTw / charsPerLine));
}

/** OOXML w:docGrid/@w:charSpace 使用 1/4096 pt 编码；小于该阈值的正整数保留为直接 twips（兼容内部测试）。 */
const OOXML_CHAR_SPACE_DXT_THRESHOLD = 1024;
const OOXML_CHAR_SPACE_DXT_PER_PT = 4096;
const DEFAULT_NORMAL_FONT_PT = 10.5;
const MIN_CHAR_GRID_PITCH_TW = 40;

export function resolveCharPitchTw(section: TypoSectionGeometry, columnWidthTw: number): number {
  if (section.docGrid.charsPerLine && section.docGrid.charsPerLine > 0) {
    return computeCharGridPitchTw(columnWidthTw, section.docGrid.charsPerLine);
  }
  if (section.docGrid.charSpaceDxt !== undefined) {
    return Math.max(
      MIN_CHAR_GRID_PITCH_TW,
      Math.round((DEFAULT_NORMAL_FONT_PT + section.docGrid.charSpaceDxt / OOXML_CHAR_SPACE_DXT_PER_PT) * 20)
    );
  }
  const rawCharSpace = section.docGrid.charSpace;
  if (rawCharSpace !== 0) {
    if (rawCharSpace < 0 || rawCharSpace >= OOXML_CHAR_SPACE_DXT_THRESHOLD) {
      return Math.max(
        MIN_CHAR_GRID_PITCH_TW,
        Math.round((DEFAULT_NORMAL_FONT_PT + rawCharSpace / OOXML_CHAR_SPACE_DXT_PER_PT) * 20)
      );
    }
    return Math.round(rawCharSpace);
  }
  return computeCharGridPitchTw(columnWidthTw, 39);
}

export function snapGlyphAdvanceToCharGrid(rawAdvanceTw: number, charPitchTw: number, isEastAsian: boolean): number {
  if (charPitchTw <= 0) return rawAdvanceTw;
  if (isEastAsian) {
    const gridCount = Math.max(1, Math.round(rawAdvanceTw / charPitchTw));
    return gridCount * charPitchTw;
  }
  const halfPitchTw = charPitchTw / 2;
  const halfCount = Math.max(1, Math.round(rawAdvanceTw / halfPitchTw));
  return halfCount * halfPitchTw;
}

export function snapToGridHeightTw(singleHeightTw: number, pitchTw: number): number {
  const gridCount = Math.max(1, Math.ceil((singleHeightTw - GRID_SNAP_TOLERANCE_TW) / pitchTw));
  return gridCount * pitchTw;
}

function autoLineHeightTw(singleHeightTw: number, props: TypoParagraphProps, section: TypoSectionGeometry): number {
  const multiple = props.lineRule === "auto" ? props.lineValue / LINE_SPACING_SINGLE_240THS : 1;
  const base = isGridSnapActive(props, section)
    ? snapToGridHeightTw(singleHeightTw, section.docGrid.linePitchTw)
    : singleHeightTw;
  return base * multiple;
}

export function computeTypoLineMetrics(
  samples: TypoLineFontSample[],
  props: TypoParagraphProps,
  section: TypoSectionGeometry,
  measurer: TypoTextMeasurer
): TypoLineMetrics {
  const acc = accumulateExtents(samples, measurer);
  let heightTw: number;
  if (props.lineRule === "exact") {
    heightTw = props.lineValue;
  } else if (props.lineRule === "atLeast") {
    const rawMinHeightTw = Math.max(props.lineValue, acc.singleHeightTw);
    heightTw = isGridSnapActive(props, section)
      ? snapToGridHeightTw(rawMinHeightTw, section.docGrid.linePitchTw)
      : rawMinHeightTw;
  } else {
    heightTw = autoLineHeightTw(acc.singleHeightTw, props, section);
  }
  const contentTw = acc.ascentTw + acc.descentTw;
  return { heightTw, baselineTw: (heightTw - contentTw) / 2 + acc.ascentTw };
}
