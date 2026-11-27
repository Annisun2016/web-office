/**
 * 墨迹：在文字正文中插入一块手写区域，用指针逐笔书写或绘制几何标注。笔迹以 SVG 路径绘制，笔画数据保存在元素的
 * data-wo-ink-strokes 属性中 (JSON)，随编辑器 DOM 保留。
 * 已实现：圆珠笔、水彩笔、荧光笔、画笔形状、触摸绘画、颜色、笔画橡皮擦、点橡皮擦、直线、矩形、波浪线、选择模式、关闭。
 */

export const INK_ATTR = "data-wo-ink";
const INK_STROKES_ATTR = "data-wo-ink-strokes";
const INK_VIEW_WIDTH = 600;
const INK_VIEW_HEIGHT = 180;
const PART_ERASE_RADIUS = 14;
const WAVE_AMPLITUDE = 4;
const WAVE_STEP_PX = 8;
const SVG_NS = "http://www.w3.org/2000/svg";

type InkPen = "ball" | "water" | "highlight";
type InkMode = "draw" | "select";
type InkEraserMode = "none" | "stroke" | "part";
export type InkShapeMode = "free" | "line" | "rect" | "wave";
type InkPenCap = "round" | "square" | "butt";

export interface InkStroke {
  points: Array<[number, number]>;
  color: string;
  width: number;
  opacity: number;
  pen: InkPen;
  cap?: InkPenCap;
}

const PEN_STYLE: Readonly<Record<InkPen, { width: number; opacity: number }>> = {
  ball: { width: 2, opacity: 1 },
  water: { width: 6, opacity: 0.45 },
  highlight: { width: 14, opacity: 0.35 }
};

const INK_COLOR_RING = ["#1f2329", "#d93026", "#189e59", "#3662ec", "#f5c400"] as const;
const PEN_CAP_RING: ReadonlyArray<InkPenCap> = ["round", "square", "butt"];

const INK_COLORS: Readonly<Record<string, string>> = {
  black: "#1f2329",
  red: "#d93026",
  green: "#189e59",
  blue: "#3662ec",
  yellow: "#f5c400"
};

interface InkTool {
  pen: InkPen;
  color: string;
  eraserMode: InkEraserMode;
  shapeMode: InkShapeMode;
  penCap: InkPenCap;
  isTouchDraw: boolean;
  mode: InkMode;
  lineWidth?: number;
}

const tool: InkTool = {
  pen: "ball",
  color: INK_COLORS.black,
  eraserMode: "none",
  shapeMode: "free",
  penCap: "round",
  isTouchDraw: false,
  mode: "draw",
  lineWidth: 3
};

let activeInk: HTMLElement | null = null;
let lastInk: HTMLElement | null = null;

export function getActiveInk(): HTMLElement | null {
  return activeInk && activeInk.isConnected ? activeInk : null;
}

export function isInkDrawing(): boolean {
  return getActiveInk() !== null && tool.mode === "draw";
}

export function setActiveInk(el: HTMLElement | null): void {
  activeInk = el;
  if (el) {
    lastInk = el;
    attachInkInteraction(el);
  }
}

/** 按几何工具模式根据起点与终点生成轨迹点序列（纯函数，供测试与渲染复用）。 */
export function buildGeometryStrokePoints(
  shapeMode: InkShapeMode,
  startPt: [number, number],
  endPt: [number, number]
): Array<[number, number]> {
  const [x0, y0] = startPt;
  const [x1, y1] = endPt;
  if (shapeMode === "line") return [startPt, endPt];
  if (shapeMode === "rect") return [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
  if (shapeMode === "wave") {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    if (dist < 2) return [startPt, endPt];
    const steps = Math.max(4, Math.round(dist / WAVE_STEP_PX));
    const nx = -dy / dist;
    const ny = dx / dist;
    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= steps; i += 1) {
      const ratio = i / steps;
      const offset = Math.sin(ratio * Math.PI * (steps / 2)) * WAVE_AMPLITUDE;
      pts.push([x0 + dx * ratio + nx * offset, y0 + dy * ratio + ny * offset]);
    }
    return pts;
  }
  return [startPt, endPt];
}

/** 点橡皮擦：擦除距离命中点半径内的采样点，将笔画拆分为保留分段。 */
export function eraseStrokePointsNear(strokes: InkStroke[], hitPt: [number, number], radius = PART_ERASE_RADIUS): InkStroke[] {
  const result: InkStroke[] = [];
  for (const stroke of strokes) {
    let chunk: Array<[number, number]> = [];
    for (const pt of stroke.points) {
      if (Math.hypot(pt[0] - hitPt[0], pt[1] - hitPt[1]) <= radius) {
        if (chunk.length >= 2) result.push({ ...stroke, points: chunk });
        chunk = [];
      } else {
        chunk.push(pt);
      }
    }
    if (chunk.length >= 2) result.push({ ...stroke, points: chunk });
  }
  return result;
}

function readStrokes(el: HTMLElement): InkStroke[] {
  const raw = el.getAttribute(INK_STROKES_ATTR);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as InkStroke[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeStrokes(el: HTMLElement, strokes: InkStroke[]): void {
  el.setAttribute(INK_STROKES_ATTR, JSON.stringify(strokes));
  renderInk(el);
}

function createStrokePathNode(stroke: InkStroke, index?: number): SVGPathElement {
  const path = document.createElementNS(SVG_NS, "path");
  const dAttr = stroke.points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  path.setAttribute("d", dAttr);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", stroke.color);
  path.setAttribute("stroke-width", String(stroke.width));
  path.setAttribute("stroke-opacity", String(stroke.opacity));
  path.setAttribute("stroke-linecap", stroke.cap ?? "round");
  path.setAttribute("stroke-linejoin", "round");
  if (index !== undefined) path.dataset.stroke = String(index);
  return path;
}

export function renderInk(el: HTMLElement): void {
  const svg = el.querySelector("svg");
  if (!svg) return;
  svg.replaceChildren();
  readStrokes(el).forEach((stroke, idx) => {
    if (stroke.points.length > 0) svg.appendChild(createStrokePathNode(stroke, idx));
  });
}

export function createInkBlock(): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute(INK_ATTR, "1");
  el.setAttribute(INK_STROKES_ATTR, "[]");
  el.style.cssText = "position:relative;margin:12px 0;border:1px dashed #94a3b8;border-radius:4px;background:#fff;";
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${INK_VIEW_WIDTH} ${INK_VIEW_HEIGHT}`);
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", String(INK_VIEW_HEIGHT));
  svg.style.display = "block";
  svg.style.touchAction = "none";
  el.appendChild(svg);
  return el;
}

function svgPoint(svg: SVGSVGElement, ev: PointerEvent): [number, number] {
  const rect = svg.getBoundingClientRect();
  const posX = ((ev.clientX - rect.left) / rect.width) * INK_VIEW_WIDTH;
  const posY = ((ev.clientY - rect.top) / rect.height) * INK_VIEW_HEIGHT;
  return [Math.max(0, Math.min(INK_VIEW_WIDTH, posX)), Math.max(0, Math.min(INK_VIEW_HEIGHT, posY))];
}

function handleEraserPointerAt(el: HTMLElement, svg: SVGSVGElement, ev: PointerEvent): void {
  if (tool.eraserMode === "stroke") {
    const idx = (ev.target as Element | null)?.getAttribute("data-stroke");
    if (idx !== null && idx !== undefined) {
      const strokes = readStrokes(el);
      strokes.splice(Number(idx), 1);
      writeStrokes(el, strokes);
    }
    return;
  }
  if (tool.eraserMode === "part") {
    writeStrokes(el, eraseStrokePointsNear(readStrokes(el), svgPoint(svg, ev)));
  }
}

function attachInkInteraction(el: HTMLElement): void {
  if (el.dataset.inkBound === "1") return;
  el.dataset.inkBound = "1";
  const svg = el.querySelector("svg");
  if (!svg) return;
  let current: InkStroke | null = null;
  let dragOrigin: [number, number] | null = null;

  svg.addEventListener("pointerdown", (ev) => {
    if (!isInkDrawing() || activeInk !== el) return;
    ev.preventDefault();
    if (tool.eraserMode !== "none") {
      handleEraserPointerAt(el, svg, ev);
      return;
    }
    const style = PEN_STYLE[tool.pen];
    const effWidth = tool.pen === "ball" ? (tool.lineWidth ?? style.width) : style.width;
    dragOrigin = svgPoint(svg, ev);
    current = { points: [dragOrigin], color: tool.color, width: effWidth, opacity: style.opacity, pen: tool.pen, cap: tool.penCap };
    svg.setPointerCapture(ev.pointerId);
  });

  svg.addEventListener("pointermove", (ev) => {
    if (!current || !dragOrigin) return;
    const pt = svgPoint(svg, ev);
    current.points = tool.shapeMode === "free" ? [...current.points, pt] : buildGeometryStrokePoints(tool.shapeMode, dragOrigin, pt);
    renderInk(el);
    svg.appendChild(createStrokePathNode(current));
  });

  const finish = (ev: PointerEvent): void => {
    if (!current) return;
    if (svg.hasPointerCapture(ev.pointerId)) svg.releasePointerCapture(ev.pointerId);
    if (current.points.length > 1) writeStrokes(el, [...readStrokes(el), current]);
    else renderInk(el);
    current = null;
    dragOrigin = null;
  };
  svg.addEventListener("pointerup", finish);
  svg.addEventListener("pointercancel", finish);
}

export function insertInkAndStart(insertHtml: (html: string) => void): HTMLElement | null {
  const el = createInkBlock();
  const id = `wo-ink-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  el.id = id;
  insertHtml(el.outerHTML);
  const placed = document.getElementById(id);
  if (!(placed instanceof HTMLElement)) return null;
  tool.mode = "draw";
  tool.eraserMode = "none";
  tool.shapeMode = "free";
  setActiveInk(placed);
  placed.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  return placed;
}

/** 为页面视图中的克隆墨迹块挂载指针手写监听，并将完成的笔画实时写回源 DOM。 */
export function bindPageViewInkCloneSurface(
  cloneEl: HTMLElement,
  sourceEl: HTMLElement,
  onStrokeCommitted: () => void
): void {
  if (cloneEl.dataset.pvInkBound === "1") return;
  cloneEl.dataset.pvInkBound = "1";
  const svg = cloneEl.querySelector("svg");
  if (!svg) return;
  let current: InkStroke | null = null;
  let originPt: [number, number] | null = null;
  svg.addEventListener("mousedown", (ev) => { if (tool.mode === "draw") ev.stopPropagation(); });
  svg.addEventListener("pointerdown", (ev) => {
    if (tool.mode !== "draw") return;
    ev.preventDefault();
    ev.stopPropagation();
    setActiveInk(sourceEl);
    if (tool.eraserMode !== "none") { handleEraserPointerAt(sourceEl, svg, ev); onStrokeCommitted(); return; }
    const penCfg = PEN_STYLE[tool.pen];
    const effWidth = tool.pen === "ball" ? (tool.lineWidth ?? penCfg.width) : penCfg.width;
    originPt = svgPoint(svg, ev);
    current = { points: [originPt], color: tool.color, width: effWidth, opacity: penCfg.opacity, pen: tool.pen, cap: tool.penCap };
    svg.setPointerCapture(ev.pointerId);
  });
  svg.addEventListener("pointermove", (ev) => {
    if (!current || !originPt) return;
    const pt = svgPoint(svg, ev);
    current.points = tool.shapeMode === "free" ? [...current.points, pt] : buildGeometryStrokePoints(tool.shapeMode, originPt, pt);
    cloneEl.setAttribute(INK_STROKES_ATTR, sourceEl.getAttribute(INK_STROKES_ATTR) ?? "[]");
    renderInk(cloneEl);
    svg.appendChild(createStrokePathNode(current));
  });
  const finishStroke = (ev: PointerEvent): void => {
    if (!current) return;
    if (svg.hasPointerCapture(ev.pointerId)) svg.releasePointerCapture(ev.pointerId);
    if (current.points.length > 1) { writeStrokes(sourceEl, [...readStrokes(sourceEl), current]); onStrokeCommitted(); }
    current = null;
    originPt = null;
  };
  svg.addEventListener("pointerup", finishStroke);
  svg.addEventListener("pointercancel", finishStroke);
}

function writeInkToolState(): void {
  const el = lastInk && lastInk.isConnected ? lastInk : null;
  if (!el) return;
  const sig = `${tool.mode}:${tool.pen}:${tool.eraserMode}:${tool.shapeMode}:${tool.penCap}:${tool.isTouchDraw ? "touch" : "ptr"}:${tool.color}`;
  el.setAttribute("data-wo-ink-tool", sig);
}

export function setInkToolColor(hexColor: string): void {
  tool.color = hexColor;
  tool.eraserMode = "none";
  const el = lastInk && lastInk.isConnected ? lastInk : null;
  if (el && tool.mode === "select") {
    const strokes = readStrokes(el).map((s) => ({ ...s, color: hexColor }));
    writeStrokes(el, strokes);
  }
  writeInkToolState();
}

const PEN_BY_CMD: Readonly<Record<string, InkPen>> = {
  inkdrawballpen: "ball",
  sp_showballpointpen: "ball",
  inkdrawwatercolorpen: "water",
  sp_showwatercolorpen: "water",
  inkdrawnitewriterpen: "highlight",
  sp_showhighlighterpen: "highlight"
};

const SHAPE_BY_CMD: Readonly<Record<string, InkShapeMode>> = {
  sp_showline: "line",
  sp_showrect: "rect",
  sp_showwave: "wave"
};

const INK_COLOR_BY_CMD: Readonly<Record<string, string>> = {
  inkdrawcoloritemyellow: INK_COLORS.yellow,
  inkdrawcoloritemred: INK_COLORS.red,
  inkdrawcoloritemgreen: INK_COLORS.green,
  inkdrawcoloritemblue: INK_COLORS.blue,
  inkdrawcoloritemblack: INK_COLORS.black
};

function applyInkShapeOrGalleryCmd(norm: string): boolean {
  const shapeMode = SHAPE_BY_CMD[norm];
  if (shapeMode) {
    tool.shapeMode = tool.shapeMode === shapeMode ? "free" : shapeMode;
    tool.eraserMode = "none";
    tool.mode = "draw";
    return true;
  }
  if (norm === "inkdrawpengallery") {
    tool.penCap = PEN_CAP_RING[(PEN_CAP_RING.indexOf(tool.penCap) + 1) % PEN_CAP_RING.length];
    tool.eraserMode = "none";
    return true;
  }
  if (norm === "inkdrawtouchtodraw") {
    tool.isTouchDraw = !tool.isTouchDraw;
    const svg = lastInk?.querySelector("svg");
    if (svg) svg.style.touchAction = tool.isTouchDraw ? "manipulation" : "none";
    return true;
  }
  if (norm === "inkcolor") {
    setInkToolColor(INK_COLOR_RING[(INK_COLOR_RING.indexOf(tool.color as typeof INK_COLOR_RING[number]) + 1) % INK_COLOR_RING.length]);
    return true;
  }
  if (norm === "sp_shape") {
    tool.shapeMode = tool.shapeMode === "free" ? "line" : tool.shapeMode === "line" ? "rect" : tool.shapeMode === "rect" ? "wave" : "free";
    tool.eraserMode = "none";
    tool.mode = "draw";
    return true;
  }
  if (norm === "inklinestyle" || norm.startsWith("inklinestyle_")) {
    const numMatch = norm.match(/(\d+(?:\.\d+)?)/);
    const curW = tool.lineWidth ?? 3;
    tool.lineWidth = numMatch ? Math.max(1, Math.min(24, Number.parseFloat(numMatch[1]))) : (curW === 3 ? 6 : curW === 6 ? 1 : 3);
    return true;
  }
  return false;
}

function applyInkCommandInner(norm: string, insertHtml: (html: string) => void): boolean {
  if (norm === "inkdrawenter") { insertInkAndStart(insertHtml); return true; }
  const matchedPen = PEN_BY_CMD[norm];
  if (matchedPen) {
    tool.pen = matchedPen;
    tool.eraserMode = "none";
    tool.shapeMode = "free";
    tool.mode = "draw";
    return true;
  }
  const matchedColor = INK_COLOR_BY_CMD[norm];
  if (matchedColor) { setInkToolColor(matchedColor); return true; }
  if (applyInkShapeOrGalleryCmd(norm)) return true;
  if (norm === "sp_pen") { tool.eraserMode = "none"; tool.shapeMode = "free"; tool.mode = "draw"; return true; }
  if (norm === "sp_inkparteraser") { tool.eraserMode = tool.eraserMode === "part" ? "none" : "part"; tool.mode = "draw"; return true; }
  if (norm === "inkdraweraser" || norm === "sp_eraser" || norm === "sp_inkalleraser") {
    tool.eraserMode = "stroke";
    tool.mode = "draw";
    return true;
  }
  if (norm === "inkdrawselectmode" || norm === "selectinkobjects") { tool.mode = "select"; tool.eraserMode = "none"; return true; }
  if (norm === "inkdrawexit" || norm === "closeinktoolscontext") {
    setActiveInk(null);
    tool.eraserMode = "none";
    tool.mode = "draw";
    return true;
  }
  return false;
}

export function applyInkCommand(norm: string, insertHtml: (html: string) => void): boolean {
  const isHandled = applyInkCommandInner(norm, insertHtml);
  if (isHandled) writeInkToolState();
  return isHandled;
}
