import type { TypoParagraphBorders, TypoRunProps } from "./TypoModel";
import { twipsToCssPx } from "./TypoUnits";

const EMPHASIS_DOT_PX = 3;
const ENCLOSE_STROKE_PX = 1.4;

/** 绘制字符下方的着重号圆点。 */
export function appendEmphasisDots(
  container: HTMLElement,
  text: string,
  leftPx: number,
  widthPx: number,
  baselinePx: number,
  fontPx: number,
  color: string
): void {
  const chars = Array.from(text).filter((ch) => ch.trim().length > 0);
  if (chars.length === 0) return;
  const stepPx = widthPx / Math.max(1, chars.length);
  const dotTopPx = baselinePx + Math.max(2, fontPx * 0.22);
  for (let i = 0; i < chars.length; i += 1) {
    const dot = document.createElement("span");
    dot.className = "wo-typo-emphasis-dot";
    dot.style.cssText = `position:absolute;left:${leftPx + stepPx * (i + 0.5) - EMPHASIS_DOT_PX / 2}px;top:${dotTopPx}px;width:${EMPHASIS_DOT_PX}px;height:${EMPHASIS_DOT_PX}px;border-radius:50%;background:${color};pointer-events:none;`;
    container.appendChild(dot);
  }
}

function buildEncloseShapeSvg(shape: "circle" | "square" | "triangle" | "rhombus", sizePx: number, color: string): string {
  const half = sizePx / 2;
  const pad = 1.5;
  if (shape === "square") {
    return `<svg xmlns='http://www.w3.org/2000/svg' width='${sizePx}' height='${sizePx}'><rect x='${pad}' y='${pad}' width='${sizePx - pad * 2}' height='${sizePx - pad * 2}' fill='none' stroke='${color}' stroke-width='${ENCLOSE_STROKE_PX}'/></svg>`;
  }
  if (shape === "triangle") {
    return `<svg xmlns='http://www.w3.org/2000/svg' width='${sizePx}' height='${sizePx}'><polygon points='${half},${pad} ${sizePx - pad},${sizePx - pad} ${pad},${sizePx - pad}' fill='none' stroke='${color}' stroke-width='${ENCLOSE_STROKE_PX}'/></svg>`;
  }
  if (shape === "rhombus") {
    return `<svg xmlns='http://www.w3.org/2000/svg' width='${sizePx}' height='${sizePx}'><polygon points='${half},${pad} ${sizePx - pad},${half} ${half},${sizePx - pad} ${pad},${half}' fill='none' stroke='${color}' stroke-width='${ENCLOSE_STROKE_PX}'/></svg>`;
  }
  return `<svg xmlns='http://www.w3.org/2000/svg' width='${sizePx}' height='${sizePx}'><circle cx='${half}' cy='${half}' r='${Math.max(4, half - pad)}' fill='none' stroke='${color}' stroke-width='${ENCLOSE_STROKE_PX}'/></svg>`;
}

/** 绘制行内字符边框或带圈字符外框。 */
export function appendCharBorderBox(
  container: HTMLElement,
  border: NonNullable<TypoRunProps["charBorder"]>,
  leftPx: number,
  topPx: number,
  widthPx: number,
  heightPx: number,
  color: string
): void {
  const box = document.createElement("div");
  if (border.encloseShape || border.isEnclosedCircle) {
    const shape = border.encloseShape ?? "circle";
    const sizePx = Math.max(widthPx, heightPx);
    const svg = buildEncloseShapeSvg(shape, sizePx, color);
    box.className = "wo-typo-enclose-shape";
    box.style.cssText = `position:absolute;left:${leftPx + (widthPx - sizePx) / 2}px;top:${topPx + (heightPx - sizePx) / 2}px;width:${sizePx}px;height:${sizePx}px;background:url("data:image/svg+xml,${encodeURIComponent(svg)}") no-repeat center/contain;pointer-events:none;`;
  } else {
    box.className = "wo-typo-char-border";
    box.style.cssText = `position:absolute;left:${leftPx - 1}px;top:${topPx}px;width:${widthPx + 2}px;height:${heightPx}px;border:${border.cssBorder};box-sizing:border-box;pointer-events:none;`;
  }
  container.appendChild(box);
}

/** 绘制点划线与双点划线 SVG 下划线。 */
export function appendComplexUnderline(
  container: HTMLElement,
  style: "dashDot" | "dashDotDot",
  leftPx: number,
  topPx: number,
  widthPx: number,
  color: string
): void {
  const period = style === "dashDot" ? 12 : 16;
  const path = style === "dashDot" ? "M0 1 H6 M8 1 H10" : "M0 1 H6 M8 1 H10 M12 1 H14";
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${period}' height='3'><path d='${path}' stroke='${color}' stroke-width='1.2' fill='none'/></svg>`;
  const line = document.createElement("div");
  line.className = `wo-typo-underline is-${style}`;
  line.style.cssText = `position:absolute;left:${leftPx}px;top:${topPx}px;width:${widthPx}px;height:3px;background:url("data:image/svg+xml,${encodeURIComponent(svg)}") repeat-x;pointer-events:none;`;
  container.appendChild(line);
}

/** 绘制中圆点前导符（·······）。 */
export function appendMiddleDotLeader(
  container: HTMLElement,
  leftPx: number,
  widthPx: number,
  baselinePx: number
): void {
  if (widthPx <= 6) return;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='6' height='4'><circle cx='3' cy='2' r='0.9' fill='#64748b'/></svg>`;
  const rule = document.createElement("div");
  rule.className = "wo-typo-tab-leader is-middleDot";
  rule.style.cssText = `position:absolute;left:${leftPx + 2}px;width:${Math.max(2, widthPx - 4)}px;top:${baselinePx - 4}px;height:4px;background:url("data:image/svg+xml,${encodeURIComponent(svg)}") repeat-x;pointer-events:none;`;
  container.appendChild(rule);
}

/** 把行内文字效果（阴影、描边、渐变填充、3D 变换）应用到字形 span。 */
export function applyRunEffectsToGlyphSpan(span: HTMLSpanElement, props?: TypoRunProps): void {
  if (!props) return;
  if (props.textShadow) span.style.textShadow = props.textShadow;
  if (props.textStroke) span.style.setProperty("-webkit-text-stroke", props.textStroke);
  if (props.transformCss) span.style.transform = props.transformCss;
  if (props.textGradient) {
    span.style.backgroundImage = props.textGradient;
    span.style.setProperty("-webkit-background-clip", "text");
    span.style.backgroundClip = "text";
    span.style.color = "transparent";
  }
}

/** 绘制段落文字的倒影镜像层。 */
export function appendReflectionClone(container: HTMLElement, sourceSpan: HTMLSpanElement, fontPx: number): void {
  const mirror = sourceSpan.cloneNode(true) as HTMLSpanElement;
  mirror.className = "wo-typo-glyph wo-typo-reflection";
  mirror.style.top = `${Number.parseFloat(sourceSpan.style.top) + fontPx * 0.95}px`;
  mirror.style.transform = "scaleY(-0.65)";
  mirror.style.opacity = "0.28";
  mirror.style.pointerEvents = "none";
  container.appendChild(mirror);
}

/** 根据段落在本页的包围盒绘制段落底纹背景色与四周边框。 */
export function paintParagraphBoxDecorations(
  container: HTMLElement,
  leftPx: number,
  topPx: number,
  widthPx: number,
  heightPx: number,
  borders?: TypoParagraphBorders,
  shadingColor?: string
): void {
  if ((!borders && !shadingColor) || widthPx <= 0 || heightPx <= 0) return;
  const box = document.createElement("div");
  box.className = "wo-typo-para-box";
  box.style.cssText = `position:absolute;left:${leftPx}px;top:${topPx}px;width:${widthPx}px;height:${heightPx}px;box-sizing:border-box;pointer-events:none;`;
  if (shadingColor) box.style.backgroundColor = shadingColor;
  if (borders?.top) box.style.borderTop = borders.top;
  if (borders?.bottom) box.style.borderBottom = borders.bottom;
  if (borders?.left) box.style.borderLeft = borders.left;
  if (borders?.right) box.style.borderRight = borders.right;
  container.appendChild(box);
}

export function resolveGlyphScriptOffsetPx(props: TypoRunProps | undefined, fontSizeTw: number): number {
  const fontPx = twipsToCssPx(fontSizeTw);
  if (props?.script === "superscript") return -fontPx * 0.35;
  if (props?.script === "subscript") return fontPx * 0.2;
  return 0;
}
