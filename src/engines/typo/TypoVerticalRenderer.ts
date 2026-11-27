import type { TextDirectionMode } from "../TextDirectionSettings";
import { resolveTypoFontFace, runFontSizeTw, type TypoTextMeasurer } from "./TypoFontMetrics";
import type { TypoLineLayout, TypoParagraph, TypoRunProps } from "./TypoModel";
import type { TypoPage } from "./TypoPaginator";
import type { TypoLayoutEnvironment } from "./TypoParagraphLayouter";
import { twipsToCssPx } from "./TypoUnits";
import {
  computeVerticalColumnMetrics,
  mapGlyphToVerticalPhysicalTopTw,
  type VerticalColumnMetrics
} from "./TypoVerticalGeometry";

const ROTATABLE_CJK_PUNCT = new Set(Array.from("（）〔〕【】《》〈〉「」『』—…～–—()[]{}"));

export function isVerticalSectionDirection(dir: TextDirectionMode | undefined): boolean {
  return Boolean(dir && dir !== "horizontal");
}

function appendVerticalGlyphDecorations(
  pageEl: HTMLElement,
  runProps: TypoRunProps | undefined,
  colLeftPx: number,
  colWidthPx: number,
  glyphTopYPx: number,
  stepPx: number,
  fontPx: number,
  color: string
): void {
  if (!runProps) return;
  const bgColor = runProps.highlight || runProps.charShading;
  if (bgColor) {
    const bgSpan = document.createElement("span");
    bgSpan.className = "wo-typo-vertical-highlight";
    bgSpan.style.position = "absolute";
    bgSpan.style.left = `${colLeftPx + (colWidthPx - fontPx) * 0.5}px`;
    bgSpan.style.top = `${glyphTopYPx}px`;
    bgSpan.style.width = `${fontPx}px`;
    bgSpan.style.height = `${Math.max(fontPx * 0.8, stepPx)}px`;
    bgSpan.style.backgroundColor = bgColor;
    bgSpan.style.pointerEvents = "none";
    pageEl.appendChild(bgSpan);
  }
  if (runProps.underline) {
    const lineSpan = document.createElement("span");
    lineSpan.className = "wo-typo-vertical-underline";
    lineSpan.style.position = "absolute";
    lineSpan.style.left = `${colLeftPx + colWidthPx * 0.5 + fontPx * 0.55}px`;
    lineSpan.style.top = `${glyphTopYPx}px`;
    lineSpan.style.height = `${Math.max(fontPx * 0.8, stepPx)}px`;
    lineSpan.style.borderRight = `1px ${runProps.underlineStyle === "double" ? "double" : runProps.underlineStyle === "dotted" ? "dotted" : runProps.underlineStyle === "dashed" ? "dashed" : "solid"} ${runProps.underlineColor || color}`;
    lineSpan.style.pointerEvents = "none";
    pageEl.appendChild(lineSpan);
  }
  if (runProps.emphasisMark) {
    const dotSpan = document.createElement("span");
    dotSpan.className = "wo-typo-emphasis-dot is-vertical";
    dotSpan.textContent = "•";
    dotSpan.style.position = "absolute";
    dotSpan.style.left = `${colLeftPx + colWidthPx * 0.5 + fontPx * 0.52}px`;
    dotSpan.style.top = `${glyphTopYPx + stepPx * 0.15}px`;
    dotSpan.style.fontSize = `${Math.max(5, fontPx * 0.45)}px`;
    dotSpan.style.lineHeight = "1";
    dotSpan.style.color = color;
    dotSpan.style.pointerEvents = "none";
    pageEl.appendChild(dotSpan);
  }
}

function buildVerticalGlyphSpan(
  text: string,
  colCenterXPx: number,
  glyphTopYPx: number,
  fontSizeTw: number,
  cssFamily: string,
  weight: number,
  italic: boolean,
  color: string,
  dir: TextDirectionMode,
  isTcy = false
): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = isTcy ? "wo-typo-glyph is-vertical is-tcy" : "wo-typo-glyph is-vertical";
  span.textContent = text;
  const fontPx = twipsToCssPx(fontSizeTw);
  span.style.font = `${italic ? "italic " : ""}${weight} ${fontPx}px ${cssFamily}`;
  span.style.lineHeight = "1";
  span.style.position = "absolute";
  const textWidthEst = isTcy ? Math.min(fontPx * 1.15, fontPx * 0.58 * Math.max(1, text.length)) : fontPx;
  span.style.left = `${colCenterXPx - textWidthEst * 0.5}px`;
  span.style.top = `${glyphTopYPx}px`;
  span.style.color = color;
  span.style.whiteSpace = "pre";
  if (isTcy && text.length > 2) {
    span.style.transform = `scaleX(${Math.max(0.5, 2 / text.length).toFixed(2)})`;
    span.style.transformOrigin = "center center";
    return span;
  }
  const isSidewaysMode = dir === "rotate90" || dir === "rotate270" || dir === "asianRotate270";
  const shouldRotate = !isTcy && (isSidewaysMode || ROTATABLE_CJK_PUNCT.has(text));
  if (shouldRotate) {
    const deg = dir === "rotate270" ? -90 : 90;
    span.style.transform = `rotate(${deg}deg)`;
    span.style.transformOrigin = "center center";
  }
  return span;
}

function paintVerticalListMarkerIfNeeded(
  pageEl: HTMLElement,
  para: TypoParagraph,
  metrics: VerticalColumnMetrics,
  colCenterXPx: number,
  dir: TextDirectionMode
): void {
  const marker = para.listMarker;
  if (!marker || !marker.text) return;
  const markerSizeTw = runFontSizeTw(marker.props);
  const face = resolveTypoFontFace(marker.props, true);
  const markerOffsetTw = Math.max(markerSizeTw, Math.round(markerSizeTw * 1.2));
  const markerYTw = metrics.isBottomToTop
    ? metrics.colStartYTw + Math.round(markerOffsetTw * 0.2)
    : Math.max(60, metrics.colStartYTw - markerOffsetTw);
  pageEl.appendChild(
    buildVerticalGlyphSpan(
      marker.text,
      colCenterXPx,
      twipsToCssPx(markerYTw),
      markerSizeTw,
      face.cssFamily,
      face.weight,
      face.italic,
      marker.props.color || "#000000",
      dir,
      true
    )
  );
}

function paintVerticalLineColumn(
  pageEl: HTMLElement,
  line: TypoLineLayout,
  para: TypoParagraph,
  isFirstLine: boolean,
  metrics: VerticalColumnMetrics,
  dir: TextDirectionMode
): void {
  const colLeftPx = twipsToCssPx(metrics.colLeftTw);
  const colWidthPx = twipsToCssPx(metrics.colWidthTw);
  const colCenterXPx = colLeftPx + colWidthPx * 0.5;
  if (isFirstLine) {
    paintVerticalListMarkerIfNeeded(pageEl, para, metrics, colCenterXPx, dir);
  }
  for (const glyph of line.glyphs) {
    if (glyph.kind === "space" || glyph.kind === "tab" || glyph.kind === "lineBreak") continue;
    const runProps = para.runs[glyph.runIndex]?.props;
    if (runProps?.isDropCapChar) continue;
    const color = runProps?.color ?? "#000000";
    const fontPx = twipsToCssPx(glyph.fontSizeTw);
    if (runProps?.tateChuYoko) {
      const yTw = mapGlyphToVerticalPhysicalTopTw(metrics, glyph, 0, glyph.fontSizeTw);
      const yPx = twipsToCssPx(yTw);
      appendVerticalGlyphDecorations(pageEl, runProps, colLeftPx, colWidthPx, yPx, fontPx, fontPx, color);
      pageEl.appendChild(
        buildVerticalGlyphSpan(glyph.text, colCenterXPx, yPx, glyph.fontSizeTw, glyph.face.cssFamily, glyph.face.weight, glyph.face.italic, color, dir, true)
      );
      continue;
    }
    const chars = Array.from(glyph.text);
    const stepTw = chars.length > 0 ? glyph.widthTw / chars.length : glyph.fontSizeTw;
    chars.forEach((charItem, charIdx) => {
      const yTw = mapGlyphToVerticalPhysicalTopTw(metrics, glyph, charIdx, stepTw);
      const yPx = twipsToCssPx(yTw);
      appendVerticalGlyphDecorations(pageEl, runProps, colLeftPx, colWidthPx, yPx, twipsToCssPx(stepTw), fontPx, color);
      pageEl.appendChild(
        buildVerticalGlyphSpan(charItem, colCenterXPx, yPx, glyph.fontSizeTw, glyph.face.cssFamily, glyph.face.weight, glyph.face.italic, color, dir, false)
      );
    });
  }
}

export function paintVerticalPageBody(
  pageEl: HTMLElement,
  page: TypoPage,
  env: TypoLayoutEnvironment,
  _measurer: TypoTextMeasurer,
  cloneOpaqueFn: (source: HTMLElement, blockIndex: number, leftPx: number, topPx: number, widthPx: number) => HTMLElement
): void {
  const sec = env.section;
  const dir = sec.writingDirection ?? "verticalRl";
  const isRightToLeft = dir === "verticalRl" || dir === "rotate90";
  const bodyTopPx = twipsToCssPx(sec.marginTopTw);
  const bodyRightEdgeTw = sec.pageWidthTw - sec.marginRightTw;
  const bodyLeftEdgeTw = sec.marginLeftTw;
  pageEl.dataset.writingDirection = dir;
  for (const item of page.items) {
    if (item.kind === "opaque") {
      if (!item.source) continue;
      const widthPx = twipsToCssPx(item.heightTw);
      const leftPx = isRightToLeft
        ? twipsToCssPx(Math.max(bodyLeftEdgeTw, bodyRightEdgeTw - item.topTw - item.heightTw))
        : twipsToCssPx(bodyLeftEdgeTw + item.topTw);
      pageEl.appendChild(cloneOpaqueFn(item.source, item.blockIndex, leftPx, bodyTopPx, widthPx));
      continue;
    }
    const metrics = computeVerticalColumnMetrics(sec, item.topTw, item.line);
    paintVerticalLineColumn(pageEl, item.line, item.paragraph, item.isParagraphFirstLine, metrics, dir);
  }
}
