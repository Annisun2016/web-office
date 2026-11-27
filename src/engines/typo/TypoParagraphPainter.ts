import { splitCombineCharactersText } from "./TypoCombineCharacters";
import { runFontSizeTw, type TypoTextMeasurer } from "./TypoFontMetrics";
import { resolveTypoMarkerPlacement } from "./TypoListMarker";
import type { TypoFontFace, TypoLineLayout, TypoParagraph, TypoParagraphLayout, TypoRubyProps, TypoRunProps } from "./TypoModel";
import {
  appendCharBorderBox,
  appendComplexUnderline,
  appendEmphasisDots,
  appendMiddleDotLeader,
  appendReflectionClone,
  applyRunEffectsToGlyphSpan,
  resolveGlyphScriptOffsetPx
} from "./TypoRunEffectsPainter";
import { twipsToCssPx } from "./TypoUnits";

/**
 * 把排版结果逐行绘制为绝对定位的 DOM 字形。
 * 每个字形 span 设 line-height:0：此时 CSS 行框基线位于 top + (ascent − descent) / 2，
 * 用与 Canvas 度量相同的 hhea ascent/descent 反算 top，使字形基线精确落在 排版引擎 计算的位置上。
 */

export interface TypoPaintOrigin {
  /** 段落所在栏左边界 (px，相对容器)。 */
  leftPx: number;
  /** 段落顶端 (px，相对容器)。 */
  topPx: number;
}

export interface TypoLinePaintOptions {
  showFormattingMarks?: boolean;
}

interface GlyphPaintSpec {
  text: string;
  face: TypoFontFace;
  fontSizeTw: number;
  color: string;
  leftPx: number;
  baselinePx: number;
  runProps?: TypoRunProps;
}

const INVISIBLE_KINDS = new Set(["space", "tab", "lineBreak"]);
const UNDERLINE_OFFSET_EM = 0.12;
const STRIKE_OFFSET_EM = 0.3;
const DECORATION_THICKNESS_EM = 0.06;
/** 波浪线的一个周期宽与高 (px)。 */
const WAVE_PERIOD_PX = 6;
const WAVE_HEIGHT_PX = 3;

function buildGlyphSpan(spec: GlyphPaintSpec, measurer: TypoTextMeasurer): HTMLSpanElement {
  const ext = measurer.measureExtentsTw(spec.face, spec.fontSizeTw);
  const span = document.createElement("span");
  span.className = "wo-typo-glyph";
  span.textContent = spec.text;
  const fontPx = twipsToCssPx(spec.fontSizeTw);
  const scriptOffsetPx = resolveGlyphScriptOffsetPx(spec.runProps, spec.fontSizeTw);
  span.style.font = `${spec.face.italic ? "italic " : ""}${spec.face.weight} ${fontPx}px ${spec.face.cssFamily}`;
  // font 简写会把 line-height 重置为 normal，必须在其后设置。
  span.style.lineHeight = "0";
  span.style.position = "absolute";
  span.style.whiteSpace = "pre";
  span.style.left = `${spec.leftPx}px`;
  span.style.top = `${spec.baselinePx + scriptOffsetPx - twipsToCssPx(ext.ascentTw - ext.descentTw) / 2}px`;
  span.style.color = spec.color;
  if (spec.runProps?.href) {
    span.dataset.woHref = spec.runProps.href;
    span.title = spec.runProps.linkTitle || spec.runProps.href;
  }
  if (spec.runProps?.dynamicPageField) {
    span.dataset.woDynamicField = spec.runProps.dynamicPageField;
  }
  if (spec.runProps?.footnoteEntry) {
    span.dataset.woFootnoteRef = spec.runProps.footnoteEntry.id;
    span.title = `${spec.runProps.footnoteEntry.marker} ${spec.runProps.footnoteEntry.text}`.trim();
  }
  applyRunEffectsToGlyphSpan(span, spec.runProps);
  return span;
}

interface DecorationSegment {
  startTw: number;
  endTw: number;
  props: TypoRunProps;
  ascentTw: number;
  descentTw: number;
  fontSizeTw: number;
}

function serializeCharBorderKey(border?: TypoRunProps["charBorder"]): string {
  return border ? `${border.cssBorder}|${border.isEnclosedCircle ? 1 : 0}|${border.encloseShape ?? ""}` : "";
}

function decorationKey(props: TypoRunProps): string {
  const hasAny = props.underline || props.strike || props.highlight || props.charShading || props.charBorder;
  if (!hasAny) return "";
  return `${props.underline ? 1 : 0}${props.strike ? 1 : 0}|${props.underlineStyle ?? ""}|${props.underlineColor ?? ""}|${props.highlight ?? ""}|${props.charShading ?? ""}|${serializeCharBorderKey(props.charBorder)}|${props.color}`;
}

/** 下划线：实线与粗线用色块；点划线与双点划线用矢量图案；其余用边框或 SVG。 */
function appendUnderline(container: HTMLElement, props: TypoRunProps, leftPx: number, topPx: number, widthPx: number, thicknessPx: number): void {
  const color = props.underlineColor ?? props.color;
  const style = props.underlineStyle ?? "solid";
  if (style === "solid" || style === "thick") {
    appendDecorationBox(container, "wo-typo-underline", leftPx, topPx, widthPx, style === "thick" ? Math.max(2.5, thicknessPx * 2) : thicknessPx, color);
    return;
  }
  if (style === "dashDot" || style === "dashDotDot") {
    appendComplexUnderline(container, style, leftPx, topPx, widthPx, color);
    return;
  }
  const line = document.createElement("div");
  line.className = `wo-typo-underline is-${style}`;
  const base = `position:absolute;left:${leftPx}px;width:${widthPx}px;pointer-events:none;`;
  if (style === "wavy") {
    const waveSvg = `<svg xmlns='http://www.w3.org/2000/svg' width='${WAVE_PERIOD_PX}' height='${WAVE_HEIGHT_PX}'><path d='M0 ${WAVE_HEIGHT_PX - 1} Q${WAVE_PERIOD_PX / 4} 0 ${WAVE_PERIOD_PX / 2} ${WAVE_HEIGHT_PX - 1} T${WAVE_PERIOD_PX} ${WAVE_HEIGHT_PX - 1}' fill='none' stroke='${color}' stroke-width='1'/></svg>`;
    line.style.cssText = `${base}top:${topPx}px;height:${WAVE_HEIGHT_PX}px;background:url("data:image/svg+xml,${encodeURIComponent(waveSvg)}") repeat-x;`;
  } else {
    line.style.cssText = `${base}top:${topPx}px;height:0;border-top:${Math.max(1, Math.round(thicknessPx))}px ${style} ${color};${style === "double" ? `border-top-width:3px;` : ""}`;
  }
  container.appendChild(line);
}

/** 行内连续、装饰相同的字形合并为一段 (段内取最大字号，以免同一条下划线忽高忽低)。 */
function collectDecorationSegments(line: TypoLineLayout, para: TypoParagraph, measurer: TypoTextMeasurer): DecorationSegment[] {
  const segments: DecorationSegment[] = [];
  let lastKey = "";
  for (const glyph of line.glyphs) {
    const props = para.runs[glyph.runIndex]?.props;
    const key = props && glyph.kind !== "lineBreak" ? decorationKey(props) : "";
    if (!props || !key) {
      lastKey = "";
      continue;
    }
    const ext = measurer.measureExtentsTw(glyph.face, glyph.fontSizeTw);
    const prev = segments[segments.length - 1];
    if (key === lastKey && prev) {
      prev.endTw = glyph.xTw + glyph.widthTw;
      prev.ascentTw = Math.max(prev.ascentTw, ext.ascentTw);
      prev.descentTw = Math.max(prev.descentTw, ext.descentTw);
      prev.fontSizeTw = Math.max(prev.fontSizeTw, glyph.fontSizeTw);
    } else {
      segments.push({ startTw: glyph.xTw, endTw: glyph.xTw + glyph.widthTw, props, ascentTw: ext.ascentTw, descentTw: ext.descentTw, fontSizeTw: glyph.fontSizeTw });
    }
    lastKey = key;
  }
  return segments;
}

function appendDecorationBox(container: HTMLElement, cls: string, leftPx: number, topPx: number, widthPx: number, heightPx: number, color: string): void {
  const box = document.createElement("div");
  box.className = cls;
  box.style.cssText = `position:absolute;left:${leftPx}px;top:${topPx}px;width:${widthPx}px;height:${heightPx}px;background:${color};pointer-events:none;`;
  container.appendChild(box);
}

/**
 * 突出显示、下划线与删除线 (只绘制，不参与排版)。
 * 假设 (未经实测校准)：突出显示覆盖字体 ascent..descent；下划线位于基线下 0.12em、删除线位于基线上 0.3em，粗细 0.06em (至少 1px)。
 */
function paintLineDecorations(container: HTMLElement, line: TypoLineLayout, para: TypoParagraph, lineLeftPx: number, baselinePx: number, measurer: TypoTextMeasurer): void {
  for (const seg of collectDecorationSegments(line, para, measurer)) {
    const leftPx = lineLeftPx + twipsToCssPx(seg.startTw);
    const widthPx = twipsToCssPx(seg.endTw - seg.startTw);
    const emPx = twipsToCssPx(seg.fontSizeTw);
    const thicknessPx = Math.max(1, emPx * DECORATION_THICKNESS_EM);
    const bgHex = seg.props.highlight || seg.props.charShading;
    const topPx = baselinePx - twipsToCssPx(seg.ascentTw);
    const boxHeightPx = twipsToCssPx(seg.ascentTw + seg.descentTw);
    if (bgHex) appendDecorationBox(container, seg.props.charShading ? "wo-typo-char-shading" : "wo-typo-highlight", leftPx, topPx, widthPx, boxHeightPx, bgHex);
    if (seg.props.charBorder) appendCharBorderBox(container, seg.props.charBorder, leftPx, topPx, widthPx, boxHeightPx, seg.props.color);
    if (seg.props.underline) appendUnderline(container, seg.props, leftPx, baselinePx + emPx * UNDERLINE_OFFSET_EM, widthPx, thicknessPx);
    if (seg.props.strike) appendDecorationBox(container, "wo-typo-strike", leftPx, baselinePx - emPx * STRIKE_OFFSET_EM, widthPx, thicknessPx, seg.props.color);
  }
}

const EDIT_MARK_COLOR = "#94a3b8";

function appendTabLeaderRule(
  container: HTMLElement,
  leader: "dotted" | "dashed" | "solid" | "middleDot",
  leftPx: number,
  widthPx: number,
  baselinePx: number
): void {
  if (leader === "middleDot") {
    appendMiddleDotLeader(container, leftPx, widthPx, baselinePx);
    return;
  }
  if (widthPx <= 4) return;
  const rule = document.createElement("div");
  rule.className = `wo-typo-tab-leader is-${leader}`;
  rule.style.cssText = `position:absolute;left:${leftPx + 2}px;width:${Math.max(1, widthPx - 4)}px;top:${baselinePx - 2}px;height:0;border-bottom:1px ${leader} #64748b;pointer-events:none;`;
  container.appendChild(rule);
}

function appendEditingMarkGlyph(
  container: HTMLElement,
  symbol: string,
  leftPx: number,
  baselinePx: number,
  fontSizeTw: number
): void {
  const mark = document.createElement("span");
  mark.className = "wo-typo-formatting-mark";
  mark.textContent = symbol;
  const fontPx = Math.max(9, twipsToCssPx(fontSizeTw) * 0.85);
  mark.style.cssText = `position:absolute;left:${leftPx}px;top:${baselinePx - fontPx * 0.78}px;font:400 ${fontPx}px system-ui,sans-serif;line-height:1;color:${EDIT_MARK_COLOR};pointer-events:none;user-select:none;`;
  container.appendChild(mark);
}

function paintLineEditingMarks(
  container: HTMLElement,
  line: TypoLineLayout,
  para: TypoParagraph,
  lineLeftPx: number,
  baselinePx: number
): void {
  for (const glyph of line.glyphs) {
    const glyphLeftPx = lineLeftPx + twipsToCssPx(glyph.xTw);
    const glyphWidthPx = twipsToCssPx(glyph.widthTw);
    if (glyph.kind === "space") {
      appendEditingMarkGlyph(container, "·", glyphLeftPx + glyphWidthPx * 0.25, baselinePx, glyph.fontSizeTw);
    } else if (glyph.kind === "tab") {
      appendEditingMarkGlyph(container, "→", glyphLeftPx + Math.max(0, glyphWidthPx * 0.4 - 4), baselinePx, glyph.fontSizeTw);
    } else if (glyph.kind === "lineBreak") {
      appendEditingMarkGlyph(container, "↓", glyphLeftPx, baselinePx, glyph.fontSizeTw);
    }
  }
  if (line.isLastLine) {
    const endXTw = line.glyphs.length > 0
      ? line.glyphs[line.glyphs.length - 1].xTw + line.glyphs[line.glyphs.length - 1].widthTw
      : 0;
    const markSizeTw = runFontSizeTw(para.markProps);
    appendEditingMarkGlyph(container, "↵", lineLeftPx + twipsToCssPx(endXTw) + 1, baselinePx, markSizeTw);
  }
}

function appendRubyRtLabel(
  container: HTMLElement,
  ruby: TypoRubyProps,
  leftPx: number,
  widthPx: number,
  baselinePx: number,
  fontSizePx: number,
  color: string
): void {
  const rtEl = document.createElement("rt");
  rtEl.className = "wo-typo-ruby-rt";
  const rtSizePx = ruby.hps
    ? Math.max(5, Math.round(twipsToCssPx(ruby.hps * 10) * 100) / 100)
    : Math.max(7, Math.round(fontSizePx * 0.5 * 100) / 100);
  const raisePx = ruby.hpsRaise ? twipsToCssPx(ruby.hpsRaise * 10) : fontSizePx;
  const topVal = Math.max(0, baselinePx - Math.max(fontSizePx * 0.85, raisePx) - rtSizePx * 0.85).toFixed(2);
  const alignKind = ruby.align ?? "distributeSpace";
  const alignCss =
    alignKind === "left"
      ? "text-align:left;"
      : alignKind === "right"
        ? "text-align:right;"
        : alignKind === "center"
          ? "text-align:center;"
          : "text-align:justify;text-align-last:justify;";
  rtEl.style.cssText =
    `position:absolute;left:${leftPx.toFixed(2)}px;width:${widthPx.toFixed(2)}px;min-width:${widthPx.toFixed(2)}px;` +
    `top:${topVal}px;font-size:${rtSizePx}px;line-height:1;${alignCss}color:${color};pointer-events:none;white-space:nowrap;`;
  rtEl.dataset.woRubyAlign = alignKind;
  rtEl.textContent = ruby.rubyText;
  container.appendChild(rtEl);
}

function paintCombineCharactersAt(
  container: HTMLElement,
  glyphText: string,
  face: TypoFontFace,
  fontSizeTw: number,
  glyphColor: string,
  leftPx: number,
  baselinePx: number,
  runProps: TypoRunProps,
  measurer: TypoTextMeasurer
): void {
  const split = splitCombineCharactersText(glyphText, runProps.combineCharacters?.brackets ?? "none");
  let cursorLeftPx = leftPx;
  if (split.leftBracket) {
    container.appendChild(
      buildGlyphSpan({ text: split.leftBracket, face, fontSizeTw, color: glyphColor, leftPx: cursorLeftPx, baselinePx, runProps }, measurer)
    );
    cursorLeftPx += twipsToCssPx(measurer.measureAdvanceTw(split.leftBracket, face, fontSizeTw));
  }
  const halfSizeTw = Math.max(80, Math.round(fontSizeTw * 0.5));
  const topAdvTw = split.topText ? measurer.measureAdvanceTw(split.topText, face, halfSizeTw) : 0;
  const botAdvTw = split.bottomText ? measurer.measureAdvanceTw(split.bottomText, face, halfSizeTw) : 0;
  const stackWidthTw = Math.max(topAdvTw, botAdvTw);
  const emPx = twipsToCssPx(fontSizeTw);
  if (split.topText) {
    const topLeftPx = cursorLeftPx + twipsToCssPx(Math.max(0, (stackWidthTw - topAdvTw) / 2));
    const topSpan = buildGlyphSpan(
      { text: split.topText, face, fontSizeTw: halfSizeTw, color: glyphColor, leftPx: topLeftPx, baselinePx: baselinePx - emPx * 0.42, runProps },
      measurer
    );
    topSpan.classList.add("is-combine-top");
    container.appendChild(topSpan);
  }
  if (split.bottomText) {
    const botLeftPx = cursorLeftPx + twipsToCssPx(Math.max(0, (stackWidthTw - botAdvTw) / 2));
    const botSpan = buildGlyphSpan(
      { text: split.bottomText, face, fontSizeTw: halfSizeTw, color: glyphColor, leftPx: botLeftPx, baselinePx: baselinePx + emPx * 0.1, runProps },
      measurer
    );
    botSpan.classList.add("is-combine-bottom");
    container.appendChild(botSpan);
  }
  cursorLeftPx += twipsToCssPx(stackWidthTw);
  if (split.rightBracket) {
    container.appendChild(
      buildGlyphSpan({ text: split.rightBracket, face, fontSizeTw, color: glyphColor, leftPx: cursorLeftPx, baselinePx, runProps }, measurer)
    );
  }
}

/** 绘制一行；lineTopPx 为该行顶端在容器中的位置 (分页后由页面坐标给出)。 */
export function paintTypoLineAt(
  container: HTMLElement,
  line: TypoLineLayout,
  para: TypoParagraph,
  origin: TypoPaintOrigin,
  measurer: TypoTextMeasurer,
  options?: TypoLinePaintOptions
): void {
  const lineLeftPx = origin.leftPx + twipsToCssPx(line.leftTw);
  const baselinePx = origin.topPx + twipsToCssPx(line.baselineTw);
  paintLineDecorations(container, line, para, lineLeftPx, baselinePx, measurer);
  for (const glyph of line.glyphs) {
    if (glyph.kind === "tab" && glyph.tabLeader && glyph.tabLeader !== "none") {
      appendTabLeaderRule(container, glyph.tabLeader, lineLeftPx + twipsToCssPx(glyph.xTw), twipsToCssPx(glyph.widthTw), baselinePx);
    }
    if (INVISIBLE_KINDS.has(glyph.kind)) continue;
    const runProps = para.runs[glyph.runIndex]?.props;
    if (runProps?.isDropCapChar) continue;
    const glyphLeftPx = lineLeftPx + twipsToCssPx(glyph.xTw + glyph.drawOffsetTw);
    const glyphBaselinePx = baselinePx + twipsToCssPx(glyph.yOffsetTw ?? 0);
    const glyphColor = runProps?.color ?? "#000000";
    if (runProps?.combineCharacters?.enabled) {
      paintCombineCharactersAt(container, glyph.text, glyph.face, glyph.fontSizeTw, glyphColor, glyphLeftPx, glyphBaselinePx, runProps, measurer);
      continue;
    }
    const span = buildGlyphSpan(
      { text: glyph.text, face: glyph.face, fontSizeTw: glyph.fontSizeTw, color: glyphColor, leftPx: glyphLeftPx, baselinePx: glyphBaselinePx, runProps },
      measurer
    );
    if (runProps?.reflectionCss) appendReflectionClone(container, span, twipsToCssPx(glyph.fontSizeTw));
    container.appendChild(span);
    if (runProps?.emphasisMark) {
      appendEmphasisDots(container, glyph.text, glyphLeftPx, twipsToCssPx(glyph.widthTw), baselinePx, twipsToCssPx(glyph.fontSizeTw), glyphColor);
    }
    if (runProps?.ruby && glyph.charOffset === 0) {
      appendRubyRtLabel(container, runProps.ruby, glyphLeftPx, twipsToCssPx(glyph.widthTw), glyphBaselinePx, twipsToCssPx(glyph.fontSizeTw), glyphColor);
    }
  }
  if (options?.showFormattingMarks) {
    paintLineEditingMarks(container, line, para, lineLeftPx, baselinePx);
  }
}

/** 列表编号绘制在首行，坐标与段落折行器的 resolveTypoMarkerPlacement 严格共享同一套防碰撞几何。 */
export function paintTypoListMarker(
  container: HTMLElement,
  line: TypoLineLayout,
  para: TypoParagraph,
  origin: TypoPaintOrigin,
  measurer: TypoTextMeasurer,
  defaultTabStopTw?: number
): void {
  const marker = para.listMarker;
  if (!marker || !marker.text) return;
  const placement = resolveTypoMarkerPlacement(marker, para.props.indLeftTw, para.props.indFirstLineTw, measurer, {
    defaultTabStopTw,
    tabStops: para.props.tabStops
  });
  const floatShiftTw = Math.max(0, line.leftTw - placement.firstLineTextLeftTw);
  const finalLeftTw = Math.max(0, placement.markerLeftTw + floatShiftTw);
  container.appendChild(
    buildGlyphSpan(
      {
        text: marker.text,
        face: placement.face,
        fontSizeTw: placement.fontSizeTw,
        color: marker.props.color,
        leftPx: origin.leftPx + twipsToCssPx(finalLeftTw),
        baselinePx: origin.topPx + twipsToCssPx(line.baselineTw)
      },
      measurer
    )
  );
}

export function paintTypoParagraph(
  container: HTMLElement,
  layout: TypoParagraphLayout,
  para: TypoParagraph,
  origin: TypoPaintOrigin,
  measurer: TypoTextMeasurer,
  defaultTabStopTw?: number
): void {
  layout.lines.forEach((line, i) => {
    const lineOrigin = { leftPx: origin.leftPx, topPx: origin.topPx + twipsToCssPx(line.topTw) };
    paintTypoLineAt(container, line, para, lineOrigin, measurer);
    if (i === 0) paintTypoListMarker(container, line, para, lineOrigin, measurer, defaultTabStopTw);
  });
}
