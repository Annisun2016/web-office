/**
 * 浮动图元非凸多边形文字环绕与顶点编辑引擎。
 * 提供多边形顶点解析、序列化、CSS shape-outside 计算、DOCX w:wrapPolygon 互转及可视化编辑层。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { t } from "../i18n";

export interface WrapPoint {
  readonly x: number;
  readonly y: number;
}

const DEFAULT_RECT_POINTS: readonly WrapPoint[] = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 100 },
  { x: 0, y: 100 }
];

const OVERLAY_CONTAINER_CLASS = "wo-wrap-points-overlay";
const ANCHOR_POINT_CLASS = "wo-wrap-point-anchor";
const SVG_POLYGON_CLASS = "wo-wrap-polygon-line";

export function parseWrapPolygon(rawCoordinateString: string): WrapPoint[] {
  if (!rawCoordinateString || !rawCoordinateString.trim()) {
    return [...DEFAULT_RECT_POINTS];
  }
  const pointTokens = rawCoordinateString.trim().split(/\s+/);
  const parsedPoints: WrapPoint[] = [];
  for (const token of pointTokens) {
    const coords = token.split(",");
    if (coords.length === 2) {
      const coordX = Number.parseFloat(coords[0]);
      const coordY = Number.parseFloat(coords[1]);
      if (Number.isFinite(coordX) && Number.isFinite(coordY)) {
        parsedPoints.push({ x: Math.max(0, Math.min(100, coordX)), y: Math.max(0, Math.min(100, coordY)) });
      }
    }
  }
  return parsedPoints.length >= 3 ? parsedPoints : [...DEFAULT_RECT_POINTS];
}

export function serializeWrapPolygon(points: readonly WrapPoint[]): string {
  return points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
}

export function computePolygonShapeOutside(points: readonly WrapPoint[]): string {
  const percentageString = points.map((point) => `${point.x.toFixed(1)}% ${point.y.toFixed(1)}%`).join(", ");
  return `polygon(${percentageString})`;
}

export function applyWrapPolygonToElement(targetEl: HTMLElement, points: readonly WrapPoint[]): void {
  const serialized = serializeWrapPolygon(points);
  targetEl.dataset.woWrapPolygon = serialized;
  const shapeOutsideCss = computePolygonShapeOutside(points);
  targetEl.style.shapeOutside = shapeOutsideCss;
  targetEl.style.clipPath = shapeOutsideCss;
}

export function buildWrapPolygonXml(points: readonly WrapPoint[]): string {
  if (points.length < 3) return "";
  const startPoint = points[0];
  const startX = Math.round((startPoint.x / 100) * 21600);
  const startY = Math.round((startPoint.y / 100) * 21600);
  const startXml = `<wp:start x="${startX}" y="${startY}"/>`;
  const lineXmls = points.slice(1).map((point) => {
    const coordX = Math.round((point.x / 100) * 21600);
    const coordY = Math.round((point.y / 100) * 21600);
    return `<wp:lineTo x="${coordX}" y="${coordY}"/>`;
  });
  const lastPoint = points[points.length - 1];
  if (Math.abs(lastPoint.x - startPoint.x) > 0.05 || Math.abs(lastPoint.y - startPoint.y) > 0.05) {
    lineXmls.push(`<wp:lineTo x="${startX}" y="${startY}"/>`);
  }
  return `<wp:wrapPolygon edited="1">${startXml}${lineXmls.join("")}</wp:wrapPolygon>`;
}

export function normalizeImportedWrapPoints(points: readonly WrapPoint[]): WrapPoint[] {
  if (points.length < 3) return [...DEFAULT_RECT_POINTS];
  const trimmed = [...points];
  const firstPt = trimmed[0];
  const lastPt = trimmed[trimmed.length - 1];
  if (trimmed.length >= 4 && Math.abs(lastPt.x - firstPt.x) < 0.25 && Math.abs(lastPt.y - firstPt.y) < 0.25) {
    trimmed.pop();
  }
  return trimmed.length >= 3 ? trimmed : [...DEFAULT_RECT_POINTS];
}

export function isDefaultRectWrapPolygon(points: readonly WrapPoint[]): boolean {
  const norm = normalizeImportedWrapPoints(points);
  if (norm.length !== 4) return false;
  const corners = new Set(norm.map((point) => `${Math.round(point.x)},${Math.round(point.y)}`));
  return corners.has("0,0") && corners.has("100,0") && corners.has("100,100") && corners.has("0,100");
}

export function computeWrapPolygonHorizontalSpanPct(
  points: readonly WrapPoint[],
  bandTopPct: number,
  bandBottomPct: number
): { minXPct: number; maxXPct: number } | null {
  if (points.length < 3) return null;
  const topY = Math.max(0, Math.min(100, Math.min(bandTopPct, bandBottomPct)));
  const botY = Math.max(0, Math.min(100, Math.max(bandTopPct, bandBottomPct)));
  const midY = (topY + botY) * 0.5;
  const hitXs: number[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const ptA = points[i];
    const ptB = points[(i + 1) % points.length];
    if (ptA.y >= topY && ptA.y <= botY) hitXs.push(ptA.x);
    for (const sampleY of [topY, midY, botY]) {
      const minEdgeY = Math.min(ptA.y, ptB.y);
      const maxEdgeY = Math.max(ptA.y, ptB.y);
      if (sampleY < minEdgeY || sampleY > maxEdgeY) continue;
      if (Math.abs(ptB.y - ptA.y) < 1e-6) {
        hitXs.push(ptA.x, ptB.x);
      } else {
        const ratio = (sampleY - ptA.y) / (ptB.y - ptA.y);
        hitXs.push(ptA.x + ratio * (ptB.x - ptA.x));
      }
    }
  }
  if (hitXs.length === 0) return null;
  return {
    minXPct: Math.max(0, Math.min(100, Math.min(...hitXs))),
    maxXPct: Math.max(0, Math.min(100, Math.max(...hitXs)))
  };
}

export function parseWrapPolygonXml(xmlString: string): WrapPoint[] {
  const points: WrapPoint[] = [];
  const regex = /<wp:(?:start|lineTo)[^>]*x="([-\d.]+)"[^>]*y="([-\d.]+)"/g;
  let match = regex.exec(xmlString);
  while (match !== null) {
    const rawX = Number.parseFloat(match[1]);
    const rawY = Number.parseFloat(match[2]);
    if (Number.isFinite(rawX) && Number.isFinite(rawY)) {
      points.push({
        x: Math.max(0, Math.min(100, (rawX / 21600) * 100)),
        y: Math.max(0, Math.min(100, (rawY / 21600) * 100))
      });
    }
    match = regex.exec(xmlString);
  }
  return normalizeImportedWrapPoints(points);
}

function createSvgPolygonOverlay(widthPx: number, heightPx: number, points: readonly WrapPoint[]): SVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(widthPx));
  svg.setAttribute("height", String(heightPx));
  svg.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;pointer-events:none;";

  const polygon = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
  polygon.setAttribute("class", SVG_POLYGON_CLASS);
  const pointString = points.map((point) => `${(point.x / 100) * widthPx},${(point.y / 100) * heightPx}`).join(" ");
  polygon.setAttribute("points", pointString);
  polygon.setAttribute("stroke", "#dc2626");
  polygon.setAttribute("stroke-width", "2");
  polygon.setAttribute("stroke-dasharray", "4 2");
  polygon.setAttribute("fill", "rgba(239, 68, 68, 0.08)");
  svg.appendChild(polygon);
  return svg;
}

function createAnchorHandle(
  pointIndex: number,
  point: WrapPoint,
  widthPx: number,
  heightPx: number,
  onDragEnd: (index: number, nextX: number, nextY: number) => void
): HTMLElement {
  const handle = document.createElement("div");
  handle.className = ANCHOR_POINT_CLASS;
  handle.dataset.pointIndex = String(pointIndex);
  const posX = (point.x / 100) * widthPx - 5;
  const posY = (point.y / 100) * heightPx - 5;
  handle.style.cssText = `position:absolute;left:${posX}px;top:${posY}px;width:10px;height:10px;background:#ffffff;border:2px solid #b91c1c;box-shadow:0 0 2px rgba(0,0,0,0.4);cursor:move;z-index:100;user-select:none;`;
  attachDragListener(handle, widthPx, heightPx, pointIndex, onDragEnd);
  return handle;
}

function attachDragListener(
  handle: HTMLElement,
  widthPx: number,
  heightPx: number,
  index: number,
  onDragEnd: (index: number, nextX: number, nextY: number) => void
): void {
  handle.addEventListener("mousedown", (mouseDownEvt: MouseEvent) => {
    mouseDownEvt.preventDefault();
    mouseDownEvt.stopPropagation();
    const startMouseX = mouseDownEvt.clientX;
    const startMouseY = mouseDownEvt.clientY;
    const initialLeft = Number.parseFloat(handle.style.left) + 5;
    const initialTop = Number.parseFloat(handle.style.top) + 5;

    const onMouseMove = (moveEvt: MouseEvent) => {
      const deltaX = moveEvt.clientX - startMouseX;
      const deltaY = moveEvt.clientY - startMouseY;
      const curLeft = Math.max(0, Math.min(widthPx, initialLeft + deltaX));
      const curTop = Math.max(0, Math.min(heightPx, initialTop + deltaY));
      handle.style.left = `${curLeft - 5}px`;
      handle.style.top = `${curTop - 5}px`;
    };

    const onMouseUp = () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      const finalLeft = Number.parseFloat(handle.style.left) + 5;
      const finalTop = Number.parseFloat(handle.style.top) + 5;
      const finalPercentX = (finalLeft / widthPx) * 100;
      const finalPercentY = (finalTop / heightPx) * 100;
      onDragEnd(index, finalPercentX, finalPercentY);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  });
}

function renderOverlayContent(
  container: HTMLElement,
  targetEl: HTMLElement,
  points: WrapPoint[],
  widthPx: number,
  heightPx: number
): void {
  container.innerHTML = "";
  const svg = createSvgPolygonOverlay(widthPx, heightPx, points);
  container.appendChild(svg);
  for (let i = 0; i < points.length; i += 1) {
    const handle = createAnchorHandle(i, points[i], widthPx, heightPx, (pointIndex, nextX, nextY) => {
      points[pointIndex] = { x: nextX, y: nextY };
      applyWrapPolygonToElement(targetEl, points);
      renderOverlayContent(container, targetEl, points, widthPx, heightPx);
    });
    container.appendChild(handle);
  }
}

export function toggleEditWrapPointsOverlay(pageEl: HTMLElement, targetEl: HTMLElement): boolean {
  const existingOverlay = pageEl.querySelector(`.${OVERLAY_CONTAINER_CLASS}`);
  if (existingOverlay) {
    existingOverlay.remove();
    showCommandExecutionToast(t("writer.selectionAndArrange.exitWrapPointsToast"));
    return false;
  }
  const targetRect = targetEl.getBoundingClientRect();
  const pageRect = pageEl.getBoundingClientRect();
  const widthPx = Math.max(20, targetRect.width || targetEl.offsetWidth);
  const heightPx = Math.max(20, targetRect.height || targetEl.offsetHeight);
  const overlayLeft = targetRect.left - pageRect.left;
  const overlayTop = targetRect.top - pageRect.top;

  const container = document.createElement("div");
  container.className = OVERLAY_CONTAINER_CLASS;
  container.style.cssText = `position:absolute;left:${overlayLeft}px;top:${overlayTop}px;width:${widthPx}px;height:${heightPx}px;pointer-events:none;z-index:90;`;

  const points = parseWrapPolygon(targetEl.dataset.woWrapPolygon ?? "");
  applyWrapPolygonToElement(targetEl, points);
  renderOverlayContent(container, targetEl, points, widthPx, heightPx);
  pageEl.appendChild(container);
  showCommandExecutionToast(t("writer.selectionAndArrange.editWrapPointsToast"));
  return true;
}
